from __future__ import annotations

import logging
from contextvars import ContextVar
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

logger = logging.getLogger("zchatbot.errors")

_request_id_ctx: ContextVar[str | None] = ContextVar("zchatbot_request_id", default=None)


def get_request_id() -> str | None:
    """Return the active HTTP request correlation ID if bound."""
    return _request_id_ctx.get()


def set_request_id(request_id: str | None) -> Any:
    """Bind a correlation ID into the active async ContextVar and return its reset token."""
    return _request_id_ctx.set(request_id)


def reset_request_id(token: Any) -> None:
    """Restore the previous correlation ID ContextVar value."""
    _request_id_ctx.reset(token)


class AppError(Exception):
    """Structured domain error safe to expose to API callers."""

    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        details: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details
        self.headers = headers or {}


def error_payload(code: str, message: str, details: dict[str, Any] | None = None) -> dict[str, Any]:
    body: dict[str, Any] = {"error": {"code": code, "message": message}}
    if details:
        body["error"]["details"] = details
    return body


def register_exception_handlers(app: FastAPI) -> None:
    """Attach unified, safe JSON exception handlers to the FastAPI application."""

    @app.exception_handler(AppError)
    async def handle_app_error(_request: Request, exc: AppError) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            content=error_payload(exc.code, exc.message, exc.details),
            headers=exc.headers,
        )

    @app.exception_handler(StarletteHTTPException)
    @app.exception_handler(HTTPException)
    async def handle_http_exception(_request: Request, exc: HTTPException) -> JSONResponse:
        detail = exc.detail if isinstance(exc.detail, str) else "Request failed."
        code = f"http_{exc.status_code}"
        return JSONResponse(
            status_code=exc.status_code,
            content=error_payload(code, detail),
            headers=getattr(exc, "headers", None) or {},
        )

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(_request: Request, exc: RequestValidationError) -> JSONResponse:
        fields = [
            {
                "loc": ".".join(str(part) for part in err.get("loc", []) if part != "body"),
                "msg": err.get("msg", "Invalid value"),
            }
            for err in exc.errors()
        ]
        return JSONResponse(
            status_code=422,
            content=error_payload(
                "validation_error",
                "Invalid request input.",
                {"fields": fields},
            ),
        )

    @app.exception_handler(Exception)
    async def handle_unexpected_error(request: Request, exc: Exception) -> JSONResponse:
        # Log only route metadata and exception type — never request bodies, tokens, or message text.
        logger.error(
            "Unhandled server error [correlation_id=%s] on %s %s: %s",
            get_request_id() or "-",
            request.method,
            request.url.path,
            type(exc).__name__,
        )
        return JSONResponse(
            status_code=500,
            content=error_payload(
                "internal_error",
                "An unexpected error occurred. Please try again.",
            ),
        )
