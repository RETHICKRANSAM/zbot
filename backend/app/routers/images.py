from __future__ import annotations

from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, File, Form, Query, Request, UploadFile
from fastapi.responses import Response

from app.auth.dependencies import AuthenticatedUser, get_current_user
from app.config import Settings, get_settings
from app.db.supabase_client import SupabaseUserDB
from app.middleware.errors import AppError
from app.middleware.rate_limit import enforce_chat_rate_limit, enforce_upload_rate_limit
from app.schemas.images import (
    SUPPORTED_ASPECT_RATIOS,
    ImageEditResponse,
    ImageGenerateRequest,
    ImageHistoryResponse,
    ImageRecordResponse,
)
from app.services.chat_service import derive_conversation_title
from app.services.image_service import GeminiImageService
from app.services.image_storage_service import ALLOWED_IMAGE_MIME_TYPES, ImageStorageService, validate_image_bytes

router = APIRouter(prefix="/api/images", tags=["images"])


def _get_image_deps(
    request: Request,
    settings: Settings = Depends(get_settings),
) -> tuple[SupabaseUserDB, ImageStorageService, GeminiImageService]:
    http_client = request.app.state.http_client
    genai_client_factory = getattr(request.app.state, "genai_client_factory", None)
    db = SupabaseUserDB(settings=settings, http_client=http_client)
    storage = ImageStorageService(settings=settings, db=db, http_client=http_client)
    image_service = GeminiImageService(
        settings=settings,
        genai_client_factory=genai_client_factory,
        http_client=http_client,
    )
    return db, storage, image_service


def _ensure_enabled(settings: Settings) -> None:
    if not settings.feature_image_generation:
        raise AppError(
            status_code=403,
            code="feature_disabled",
            message="Image generation is currently disabled on the server.",
        )


def _parse_optional_uuid(raw_value: str | None, field_name: str) -> str | None:
    if raw_value is None or not raw_value.strip():
        return None
    try:
        return str(UUID(raw_value.strip()))
    except ValueError as exc:
        raise AppError(
            status_code=400,
            code="validation_error",
            message=f"Invalid UUID for '{field_name}'.",
        ) from exc


@router.post("/generate", response_model=ImageRecordResponse, status_code=201)
async def generate_image(
    request: Request,
    body: ImageGenerateRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    deps: tuple[SupabaseUserDB, ImageStorageService, GeminiImageService] = Depends(_get_image_deps),
) -> ImageRecordResponse:
    """Generate a new image with Gemini and persist it to private Supabase Storage."""
    _ensure_enabled(settings)
    enforce_chat_rate_limit(request, user.id, settings.rate_limit_chat_per_minute)
    db, storage, image_service = deps

    conv_id = str(body.conversation_id) if body.conversation_id else None
    conversation: dict[str, Any] | None = None
    if conv_id:
        conversation = await db.get_conversation(user, conv_id)

    generated = await image_service.generate_image(
        prompt=body.prompt,
        aspect_ratio=body.aspect_ratio,
        model=body.model,
    )

    if body.save_to_chat:
        if conv_id is None:
            conversation = await db.create_conversation(
                user,
                title=derive_conversation_title(body.prompt),
            )
            conv_id = str(conversation["id"])
        elif conversation is not None and conversation.get("title") == "New Chat":
            existing_msgs = await db.list_messages(user, conv_id, limit=5)
            if not existing_msgs:
                new_title = derive_conversation_title(body.prompt)
                if new_title != "New Chat":
                    conversation = await db.update_conversation(user, conv_id, {"title": new_title})

    row = await storage.save_image(
        user,
        data=generated.data,
        mime_type=generated.mime_type,
        prompt=body.prompt,
        model=generated.model,
        image_type="generated",
        aspect_ratio=body.aspect_ratio,
        conversation_id=conv_id,
    )
    hydrated = await storage.hydrate_response(user, row, caption=generated.caption)

    if not body.save_to_chat or conv_id is None:
        return hydrated

    user_msg: dict[str, Any] | None = None
    if body.replace_message_id is not None:
        existing_msgs = await db.list_messages(user, conv_id, limit=200)
        target_str = str(body.replace_message_id)
        for msg in existing_msgs:
            if str(msg.get("id")) == target_str:
                await db.delete_messages_from(user, conv_id, str(msg["created_at"]))
                break
    elif body.create_user_message:
        user_msg = await db.create_message(
            user,
            conversation_id=conv_id,
            role="user",
            content=body.prompt,
            status="completed",
        )

    stored_image_meta = hydrated.model_dump(
        mode="json",
        exclude={"conversation", "user_message", "assistant_message"},
    )
    assistant_content = (generated.caption or "").strip()
    assistant_msg = await db.create_message(
        user,
        conversation_id=conv_id,
        role="assistant",
        content=assistant_content,
        status="completed",
        model=generated.model,
        metadata={"generated_image": stored_image_meta},
    )

    return hydrated.model_copy(
        update={
            "conversation": conversation,
            "user_message": user_msg,
            "assistant_message": assistant_msg,
        }
    )


@router.post("/edit", response_model=ImageEditResponse, status_code=201)
async def edit_image(
    request: Request,
    prompt: str = Form(..., min_length=1, max_length=4000),
    aspect_ratio: str = Form("1:1"),
    conversation_id: str | None = Form(None),
    source_image_id: str | None = Form(None),
    model: str | None = Form(None),
    file: UploadFile | None = File(None),
    user: AuthenticatedUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    deps: tuple[SupabaseUserDB, ImageStorageService, GeminiImageService] = Depends(_get_image_deps),
) -> ImageEditResponse:
    """Edit an uploaded or previously generated image using Gemini multimodal editing."""
    _ensure_enabled(settings)
    enforce_upload_rate_limit(request, user.id, settings.rate_limit_upload_per_minute)
    db, storage, image_service = deps

    clean_prompt = prompt.strip()
    if not clean_prompt:
        raise AppError(status_code=400, code="validation_error", message="Editing prompt cannot be blank.")

    clean_ratio = aspect_ratio.strip() or "1:1"
    if clean_ratio not in SUPPORTED_ASPECT_RATIOS:
        raise AppError(
            status_code=400,
            code="validation_error",
            message=f"Unsupported aspect ratio '{clean_ratio}'. Allowed: {', '.join(SUPPORTED_ASPECT_RATIOS)}.",
        )

    conv_id = _parse_optional_uuid(conversation_id, "conversation_id")
    if conv_id:
        await db.get_conversation(user, conv_id)

    parsed_source_id = _parse_optional_uuid(source_image_id, "source_image_id")
    if file is None and parsed_source_id is None:
        raise AppError(
            status_code=400,
            code="missing_source_image",
            message="Provide either an image file upload or an existing source_image_id to edit.",
        )

    max_bytes = settings.image_max_upload_mb * 1024 * 1024
    source_row: dict | None = None
    original_row: dict | None = None

    if file is not None:
        raw_bytes = await file.read(max_bytes + 1)
        source_mime, _ = validate_image_bytes(
            raw_bytes,
            declared_mime=file.content_type,
            max_bytes=max_bytes,
        )
        # Store and preserve the original uploaded image privately before running the edit
        source_row = await storage.save_image(
            user,
            data=raw_bytes,
            mime_type=source_mime,
            prompt="Original uploaded image",
            model=image_service._resolve_model(model),
            image_type="uploaded",
            aspect_ratio=clean_ratio,
            conversation_id=conv_id,
        )
        original_row = source_row
        parent_id = str(source_row["id"])
        original_id = str(source_row["id"])
        source_bytes = raw_bytes
    else:
        assert parsed_source_id is not None
        source_row = await storage.get_image_record(user, parsed_source_id)
        source_bytes, source_mime = await storage.download_bytes(user, str(source_row["storage_path"]))
        parent_id = str(source_row["id"])
        original_id = str(source_row.get("original_image_id") or source_row["id"])
        if original_id == parent_id:
            original_row = source_row
        else:
            try:
                original_row = await storage.get_image_record(user, original_id)
            except AppError:
                original_row = source_row

    edited = await image_service.edit_image(
        source_bytes=source_bytes,
        source_mime=source_mime,
        prompt=clean_prompt,
        aspect_ratio=clean_ratio,
        model=model,
    )

    edited_row = await storage.save_image(
        user,
        data=edited.data,
        mime_type=edited.mime_type,
        prompt=clean_prompt,
        model=edited.model,
        image_type="edited",
        aspect_ratio=clean_ratio,
        conversation_id=conv_id or (str(source_row["conversation_id"]) if source_row.get("conversation_id") else None),
        parent_image_id=parent_id,
        original_image_id=original_id,
    )

    edited_resp = await storage.hydrate_response(user, edited_row, caption=edited.caption)
    source_resp = await storage.hydrate_response(user, source_row) if source_row else None
    original_resp = (
        source_resp
        if original_row is not None and source_row is not None and original_row["id"] == source_row["id"]
        else (await storage.hydrate_response(user, original_row) if original_row else None)
    )

    return ImageEditResponse(
        image=edited_resp,
        source_image=source_resp,
        original_image=original_resp,
    )


@router.get("/history", response_model=ImageHistoryResponse)
async def get_image_history(
    conversation_id: UUID | None = Query(default=None),
    limit: int = Query(default=40, ge=1, le=100),
    user: AuthenticatedUser = Depends(get_current_user),
    deps: tuple[SupabaseUserDB, ImageStorageService, GeminiImageService] = Depends(_get_image_deps),
) -> ImageHistoryResponse:
    """List the authenticated user's generated and edited images with fresh signed URLs."""
    _, storage, _ = deps
    rows = await storage.list_image_records(
        user,
        conversation_id=str(conversation_id) if conversation_id else None,
        limit=limit,
    )
    items: list[ImageRecordResponse] = []
    for row in rows:
        items.append(await storage.hydrate_response(user, row))
    return ImageHistoryResponse(images=items)


@router.get("/{image_id}", response_model=ImageRecordResponse)
async def get_image(
    image_id: UUID,
    user: AuthenticatedUser = Depends(get_current_user),
    deps: tuple[SupabaseUserDB, ImageStorageService, GeminiImageService] = Depends(_get_image_deps),
) -> ImageRecordResponse:
    """Fetch a single private user image record and signed URL by ID."""
    _, storage, _ = deps
    row = await storage.get_image_record(user, str(image_id))
    return await storage.hydrate_response(user, row)


@router.get("/{image_id}/download")
async def download_image(
    image_id: UUID,
    user: AuthenticatedUser = Depends(get_current_user),
    deps: tuple[SupabaseUserDB, ImageStorageService, GeminiImageService] = Depends(_get_image_deps),
) -> Response:
    """Stream private image bytes as a downloadable file for the owning user."""
    _, storage, _ = deps
    row = await storage.get_image_record(user, str(image_id))
    data, mime_type = await storage.download_bytes(user, str(row["storage_path"]))
    ext = ALLOWED_IMAGE_MIME_TYPES.get(mime_type, "png")
    filename = f"z-image-{str(image_id)[:8]}.{ext}"
    return Response(
        content=data,
        media_type=mime_type,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
