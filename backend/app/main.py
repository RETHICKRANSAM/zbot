from __future__ import annotations

import asyncio
import logging
import os
import re
import uuid
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware

from app.auth.dependencies import _jwks_cache
from app.config import Settings, get_settings
from app.middleware.errors import register_exception_handlers, reset_request_id, set_request_id
from app.routers import (
    account,
    auth,
    chat,
    conversations,
    documents,
    feedback,
    health,
    images,
    memories,
    settings as settings_router,
    voice,
)
from app.services.llm_service import _default_genai_client_factory, close_cached_genai_clients

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)
# Prevent httpx from logging full URLs/headers at INFO level.
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)


_SAFE_REQUEST_ID_PATTERN = re.compile(r"^[A-Za-z0-9._-]{1,64}$")


async def _prewarm_backend(cfg: Settings, client: httpx.AsyncClient, loop: asyncio.AbstractEventLoop) -> None:
    """Warm JWKS keys and default Gemini client asynchronously right after server boot."""
    tasks: list[object] = []
    if cfg.supabase_url:
        tasks.append(_jwks_cache.get_signing_key(cfg.supabase_url, None, client))

    gemini = cfg.get_providers().get("gemini")
    if gemini and gemini.api_key:
        tasks.append(
            asyncio.to_thread(
                _default_genai_client_factory,
                gemini.api_key,
                int(cfg.llm_timeout_seconds * 1000),
                _loop=loop,
            )
        )

    if tasks:
        await asyncio.gather(*tasks, return_exceptions=True)


def create_app(
    *,
    settings: Settings | None = None,
    http_client: httpx.AsyncClient | None = None,
) -> FastAPI:
    cfg = settings or get_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        if http_client is not None:
            app.state.http_client = http_client
            try:
                yield
            finally:
                await close_cached_genai_clients()
        else:
            async with httpx.AsyncClient(
                limits=httpx.Limits(
                    max_connections=100,
                    max_keepalive_connections=30,
                    keepalive_expiry=60.0,
                ),
                timeout=httpx.Timeout(30.0, connect=6.0),
            ) as client:
                app.state.http_client = client
                warm_task: asyncio.Task[None] | None = None
                if cfg.app_env != "test" and not os.getenv("PYTEST_CURRENT_TEST"):
                    loop = asyncio.get_running_loop()
                    warm_task = asyncio.create_task(_prewarm_backend(cfg, client, loop))
                try:
                    yield
                finally:
                    if warm_task is not None:
                        if not warm_task.done():
                            warm_task.cancel()
                        try:
                            await warm_task
                        except (asyncio.CancelledError, Exception):
                            pass
                    await close_cached_genai_clients()

    app = FastAPI(
        title=cfg.app_name,
        version=cfg.app_version,
        description="Full-stack AI Assistant API with Supabase Auth, RLS isolation, and configurable LLM streaming.",
        docs_url="/docs",
        redoc_url="/redoc",
        openapi_url="/openapi.json",
        lifespan=lifespan,
    )

    # Allow dependency injection override of Settings in tests
    if settings is not None:
        app.dependency_overrides[get_settings] = lambda: cfg
    if http_client is not None:
        app.state.http_client = http_client

    @app.middleware("http")
    async def attach_correlation_id(request: Request, call_next):
        raw_id = (
            request.headers.get("X-Request-Id")
            or request.headers.get("X-Correlation-Id")
            or ""
        ).strip()
        correlation_id = raw_id if _SAFE_REQUEST_ID_PATTERN.fullmatch(raw_id) else uuid.uuid4().hex[:16]
        token = set_request_id(correlation_id)
        try:
            response = await call_next(request)
        finally:
            reset_request_id(token)
        response.headers["X-Request-Id"] = correlation_id
        return response

    cors_origins = cfg.cors_origins_list
    if "*" in cors_origins:
        raise ValueError(
            "CORS_ORIGINS must not contain '*' when allow_credentials=True. "
            "Configure explicit origin(s) instead."
        )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=cors_origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "X-Request-Id"],
        expose_headers=["X-Request-Id"],
    )

    register_exception_handlers(app)

    app.include_router(health.router)
    app.include_router(auth.router)
    app.include_router(settings_router.router)
    app.include_router(conversations.router)
    app.include_router(chat.router)
    app.include_router(images.router)
    app.include_router(voice.router)
    app.include_router(memories.router)
    app.include_router(documents.router)
    app.include_router(feedback.router)
    app.include_router(account.router)

    return app


app = create_app()
