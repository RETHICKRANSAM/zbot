from __future__ import annotations

import asyncio
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request, Response, status

from app.auth.dependencies import AuthenticatedUser, get_current_user
from app.config import Settings, get_settings
from app.db.supabase_client import SupabaseUserDB
from app.middleware.errors import AppError
from app.schemas.models import (
    ConversationCreateRequest,
    ConversationDetailResponse,
    ConversationResponse,
    ConversationUpdateRequest,
    MessageResponse,
)
from app.services.image_storage_service import ALLOWED_IMAGE_MIME_TYPES, ImageStorageService, _append_download_query

router = APIRouter(prefix="/api/conversations", tags=["conversations"])


def _get_db(request: Request, settings: Settings = Depends(get_settings)) -> SupabaseUserDB:
    return SupabaseUserDB(settings=settings, http_client=request.app.state.http_client)


@router.get("", response_model=list[ConversationResponse])
async def list_conversations(
    q: str | None = Query(default=None, max_length=120, description="Optional title search filter"),
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    user: AuthenticatedUser = Depends(get_current_user),
    db: SupabaseUserDB = Depends(_get_db),
) -> list[ConversationResponse]:
    """List or search the authenticated user's conversations ordered by most recently updated."""
    rows = await db.list_conversations(user, search_query=q, limit=limit, offset=offset)
    return [ConversationResponse(**row) for row in rows]


@router.post("", response_model=ConversationResponse, status_code=status.HTTP_201_CREATED)
async def create_conversation(
    body: ConversationCreateRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    db: SupabaseUserDB = Depends(_get_db),
) -> ConversationResponse:
    """Create a new empty conversation for the authenticated user."""
    row = await db.create_conversation(user, title=body.title)
    return ConversationResponse(**row)


@router.get("/{conversation_id}", response_model=ConversationDetailResponse)
async def get_conversation(
    conversation_id: UUID,
    user: AuthenticatedUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    db: SupabaseUserDB = Depends(_get_db),
) -> ConversationDetailResponse:
    """Fetch a single conversation and its ordered messages."""
    cid = str(conversation_id)
    conv, messages = await asyncio.gather(
        db.get_conversation(user, cid),
        db.list_messages(user, cid),
    )

    storage: ImageStorageService | None = None
    image_targets: list[tuple[dict, dict, str]] = []
    for msg in messages:
        meta = msg.get("metadata")
        if not isinstance(meta, dict):
            continue
        gen_img = meta.get("generated_image")
        if not isinstance(gen_img, dict) or not gen_img.get("storage_path"):
            continue
        if storage is None:
            storage = ImageStorageService(settings=settings, db=db, http_client=db.http_client)
        image_targets.append((meta, gen_img, str(gen_img["storage_path"])))

    if storage is not None and image_targets:
        signed_results = await asyncio.gather(
            *(storage.create_signed_url(user, path) for _, _, path in image_targets),
            return_exceptions=True,
        )
        for (meta, gen_img, _), signed_url in zip(image_targets, signed_results, strict=True):
            if isinstance(signed_url, Exception) or not isinstance(signed_url, str):
                continue
            ext = ALLOWED_IMAGE_MIME_TYPES.get(str(gen_img.get("mime_type") or ""), "png")
            img_id = str(gen_img.get("id") or "image")
            filename = f"z-image-{img_id[:8]}.{ext}"
            meta["generated_image"] = {
                **gen_img,
                "signed_url": signed_url,
                "download_url": _append_download_query(signed_url, filename),
            }

    return ConversationDetailResponse(
        conversation=ConversationResponse(**conv),
        messages=[MessageResponse(**m) for m in messages],
    )


@router.patch("/{conversation_id}", response_model=ConversationResponse)
async def rename_conversation(
    conversation_id: UUID,
    body: ConversationUpdateRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    db: SupabaseUserDB = Depends(_get_db),
) -> ConversationResponse:
    """Rename an existing conversation."""
    updated = await db.update_conversation(user, str(conversation_id), {"title": body.title})
    return ConversationResponse(**updated)


@router.delete("/{conversation_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_conversation(
    conversation_id: UUID,
    user: AuthenticatedUser = Depends(get_current_user),
    db: SupabaseUserDB = Depends(_get_db),
) -> Response:
    """Delete a conversation and all its messages (cascaded in PostgreSQL)."""
    await db.delete_conversation(user, str(conversation_id))
    return Response(status_code=status.HTTP_204_NO_CONTENT)
