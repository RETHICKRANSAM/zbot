from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, Field, field_validator

SUPPORTED_ASPECT_RATIOS: tuple[str, ...] = ("1:1", "16:9", "9:16", "4:3", "3:4")
AspectRatioType = Literal["1:1", "16:9", "9:16", "4:3", "3:4"]
ImageType = Literal["generated", "uploaded", "edited"]


class ImageGenerateRequest(BaseModel):
    prompt: str = Field(..., min_length=1, max_length=4000)
    aspect_ratio: AspectRatioType = "1:1"
    conversation_id: UUID | None = None
    model: str | None = Field(default=None, max_length=128)
    save_to_chat: bool = False
    create_user_message: bool = True
    replace_message_id: UUID | None = None

    @field_validator("prompt")
    @classmethod
    def clean_prompt(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Image prompt cannot be blank.")
        return cleaned


class ImageRecordResponse(BaseModel):
    id: UUID
    user_id: UUID
    conversation_id: UUID | None = None
    parent_image_id: UUID | None = None
    original_image_id: UUID | None = None
    prompt: str
    model: str
    image_type: ImageType
    aspect_ratio: str
    mime_type: str
    storage_path: str
    signed_url: str
    download_url: str
    caption: str | None = None
    created_at: datetime
    updated_at: datetime
    conversation: dict[str, Any] | None = None
    user_message: dict[str, Any] | None = None
    assistant_message: dict[str, Any] | None = None


class ImageEditResponse(BaseModel):
    image: ImageRecordResponse
    source_image: ImageRecordResponse | None = None
    original_image: ImageRecordResponse | None = None


class ImageHistoryResponse(BaseModel):
    images: list[ImageRecordResponse]
