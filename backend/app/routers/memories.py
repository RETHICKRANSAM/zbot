from __future__ import annotations

from datetime import datetime
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request, Response, status
from pydantic import BaseModel, Field, field_validator

from app.auth.dependencies import AuthenticatedUser, get_current_user
from app.config import Settings, get_settings
from app.db.supabase_client import SupabaseUserDB
from app.middleware.errors import AppError
from app.services.embedding_service import EmbeddingService
from app.services.memory_service import MemoryService

router = APIRouter(prefix="/api/memories", tags=["memories"])


class MemoryCreateRequest(BaseModel):
    content: str = Field(..., min_length=1, max_length=2000)
    category: str = Field(default="general", max_length=40)

    @field_validator("content")
    @classmethod
    def strip_content(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Memory content cannot be blank.")
        return cleaned


class MemoryUpdateRequest(BaseModel):
    content: str | None = Field(default=None, min_length=1, max_length=2000)
    category: str | None = Field(default=None, max_length=40)

    @field_validator("content")
    @classmethod
    def strip_content(cls, v: str | None) -> str | None:
        if v is None:
            return None
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Memory content cannot be blank.")
        return cleaned


class MemoryResponse(BaseModel):
    id: UUID
    user_id: UUID
    content: str
    category: str
    created_at: datetime
    updated_at: datetime


def _ensure_memory_enabled(settings: Settings) -> None:
    if not settings.feature_memory:
        raise AppError(
            status_code=403,
            code="feature_disabled",
            message="Long-term memory is currently disabled on the server.",
        )


def _get_memory_service(
    request: Request,
    settings: Settings = Depends(get_settings),
) -> MemoryService:
    http_client = request.app.state.http_client
    embedding_factory = getattr(request.app.state, "embedding_client_factory", None) or getattr(
        request.app.state, "genai_client_factory", None
    )
    db = SupabaseUserDB(settings=settings, http_client=http_client)
    embedding_service = EmbeddingService(settings=settings, genai_client_factory=embedding_factory)
    return MemoryService(settings=settings, db=db, embedding_service=embedding_service)


@router.get("", response_model=list[MemoryResponse])
async def list_memories(
    category: str | None = Query(default=None, max_length=40),
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: AuthenticatedUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    memory_service: MemoryService = Depends(_get_memory_service),
) -> list[MemoryResponse]:
    """List the authenticated user's saved long-term memories."""
    _ensure_memory_enabled(settings)
    rows = await memory_service.list_memories(user, category=category, limit=limit, offset=offset)
    return [MemoryResponse(**row) for row in rows]


@router.post("", response_model=MemoryResponse, status_code=status.HTTP_201_CREATED)
async def create_memory(
    body: MemoryCreateRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    memory_service: MemoryService = Depends(_get_memory_service),
) -> MemoryResponse:
    """Save a new long-term memory with its Gemini vector embedding."""
    _ensure_memory_enabled(settings)
    row = await memory_service.save_memory(user, content=body.content, category=body.category)
    return MemoryResponse(**row)


@router.patch("/{memory_id}", response_model=MemoryResponse)
async def update_memory(
    memory_id: UUID,
    body: MemoryUpdateRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    memory_service: MemoryService = Depends(_get_memory_service),
) -> MemoryResponse:
    """Edit an existing long-term memory (re-embeds automatically when content changes)."""
    _ensure_memory_enabled(settings)
    row = await memory_service.update_memory(
        user,
        str(memory_id),
        content=body.content,
        category=body.category,
    )
    return MemoryResponse(**row)


@router.delete("/{memory_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_memory(
    memory_id: UUID,
    user: AuthenticatedUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    memory_service: MemoryService = Depends(_get_memory_service),
) -> Response:
    """Delete a saved long-term memory belonging to the authenticated user."""
    _ensure_memory_enabled(settings)
    await memory_service.delete_memory(user, str(memory_id))
    return Response(status_code=status.HTTP_204_NO_CONTENT)
