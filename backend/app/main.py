from __future__ import annotations

import logging
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.config import Settings, get_settings
from app.middleware.errors import register_exception_handlers
from app.routers import auth, chat, conversations, health, images, settings as settings_router, voice

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)
# Prevent httpx from logging full URLs/headers at INFO level.
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)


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
            async with httpx.AsyncClient() as client:
                app.state.http_client = client
                yield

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
