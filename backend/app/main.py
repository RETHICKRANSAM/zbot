from __future__ import annotations

import asyncio
import logging
import os
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.auth.dependencies import _jwks_cache
from app.config import Settings, get_settings
from app.middleware.errors import register_exception_handlers
from app.routers import auth, chat, conversations, health, images, settings as settings_router, voice
from app.services.llm_service import _default_genai_client_factory

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)
# Prevent httpx from logging full URLs/headers at INFO level.
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)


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
            yield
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
                    if warm_task is not None and not warm_task.done():
                        warm_task.cancel()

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

    app.add_middleware(
        CORSMiddleware,
        allow_origins=cfg.cors_origins_list,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type"],
    )

    register_exception_handlers(app)

    app.include_router(health.router)
    app.include_router(auth.router)
    app.include_router(settings_router.router)
    app.include_router(conversations.router)
    app.include_router(chat.router)
    app.include_router(images.router)
    app.include_router(voice.router)

    return app


app = create_app()
