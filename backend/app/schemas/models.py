from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, Field, field_validator

from app.schemas.voice import (
    DEFAULT_CURATED_VOICE_ID,
    VoiceLanguagePreference,
    VoiceOption,
    _validate_optional_identifier,
)


class FeatureFlags(BaseModel):
    memory: bool = False
    documents: bool = False
    feedback: bool = False
    web_search: bool = False
    voice: bool = False
    export: bool = False


class PublicProviderInfo(BaseModel):
    id: str
    label: str
    models: list[str]


class PublicConfigResponse(BaseModel):
    app_name: str
    default_provider: str
    default_model: str
    default_temperature: float
    default_max_tokens: int
    default_system_prompt: str
    providers: list[PublicProviderInfo]
    features: FeatureFlags
    image_generation_enabled: bool = False
    default_image_model: str = "gemini-2.5-flash-image"
    image_models: list[str] = Field(default_factory=list)
    image_aspect_ratios: list[str] = Field(default_factory=list)
    default_voice_id: str = DEFAULT_CURATED_VOICE_ID
    default_voice_language: VoiceLanguagePreference = "auto"
    default_voice_speed: float = 1.0
    voice_languages: list[str] = Field(default_factory=list)
    voice_options: list[VoiceOption] = Field(default_factory=list)


class HealthResponse(BaseModel):
    status: Literal["ok"] = "ok"
    app: str
    version: str


class AuthUserResponse(BaseModel):
    id: str
    email: str | None = None


class UserModelSettings(BaseModel):
    provider: str | None = Field(default=None, max_length=64)
    model: str | None = Field(default=None, max_length=128)
    temperature: float | None = Field(default=None, ge=0.0, le=2.0)
    max_tokens: int | None = Field(default=None, ge=64, le=32768)
    system_prompt: str | None = Field(default=None, max_length=4000)
    memory_enabled: bool | None = None
    auto_speak: bool | None = None
    preferred_language: VoiceLanguagePreference | None = None
    voice_stability: float | None = Field(default=None, ge=0.0, le=1.0)
    voice_style: float | None = Field(default=None, ge=0.0, le=1.0)
    voice_similarity_boost: float | None = Field(default=None, ge=0.0, le=1.0)

    @field_validator("preferred_language", mode="before")
    @classmethod
    def normalize_preferred_language(cls, v: Any) -> Any:
        if isinstance(v, str):
            cleaned = v.strip().lower()
            return cleaned or None
        return v


class SettingsResponse(BaseModel):
    id: str
    email: str | None = None
    display_name: str | None = None
    avatar_url: str | None = None
    theme: Literal["system", "light", "dark"] = "system"
    provider: str
    model: str
    temperature: float
    max_tokens: int
    system_prompt: str
    web_search_enabled: bool = True
    memory_enabled: bool = True
    auto_speak: bool = False
    preferred_language: VoiceLanguagePreference = "auto"
    voice_enabled: bool = True
    voice_id: str = DEFAULT_CURATED_VOICE_ID
    voice_language: VoiceLanguagePreference = "auto"
    voice_speed: float = 1.0
    voice_stability: float = 0.55
    voice_style: float = 0.10
    voice_similarity_boost: float = 0.80
    voice_auto_detect: bool = True
    features: FeatureFlags


class UpdateSettingsRequest(BaseModel):
    display_name: str | None = Field(default=None, max_length=100)
    avatar_url: str | None = Field(default=None, max_length=1024)
    theme: Literal["system", "light", "dark"] | None = None
    provider: str | None = Field(default=None, max_length=64)
    model: str | None = Field(default=None, max_length=128)
    temperature: float | None = Field(default=None, ge=0.0, le=2.0)
    max_tokens: int | None = Field(default=None, ge=64, le=32768)
    system_prompt: str | None = Field(default=None, max_length=4000)
    web_search_enabled: bool | None = None
    memory_enabled: bool | None = None
    auto_speak: bool | None = None
    preferred_language: VoiceLanguagePreference | None = None
    voice_enabled: bool | None = None
    voice_id: str | None = Field(default=None, max_length=128)
    voice_language: VoiceLanguagePreference | None = None
    voice_speed: float | None = Field(default=None, ge=0.7, le=1.2)
    voice_stability: float | None = Field(default=None, ge=0.0, le=1.0)
    voice_style: float | None = Field(default=None, ge=0.0, le=1.0)
    voice_similarity_boost: float | None = Field(default=None, ge=0.0, le=1.0)
    voice_auto_detect: bool | None = None

    @field_validator("voice_id")
    @classmethod
    def validate_voice_id(cls, v: str | None) -> str | None:
        return _validate_optional_identifier(v)

    @field_validator("voice_language", "preferred_language", mode="before")
    @classmethod
    def normalize_voice_language(cls, v: Any) -> Any:
        if isinstance(v, str):
            cleaned = v.strip().lower()
            return cleaned or None
        return v

    @field_validator("avatar_url")
    @classmethod
    def validate_avatar_url(cls, v: str | None) -> str | None:
        if v is None:
            return None
        cleaned = v.strip()
        if not cleaned:
            return None
        if not cleaned.startswith(("https://", "http://")):
            raise ValueError("Avatar URL must use http:// or https://.")
        return cleaned


class ConversationCreateRequest(BaseModel):
    title: str = Field(default="New Chat", min_length=1, max_length=120)

    @field_validator("title")
    @classmethod
    def strip_title(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Title cannot be blank.")
        return cleaned


class ConversationUpdateRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=120)

    @field_validator("title")
    @classmethod
    def strip_title(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Title cannot be blank.")
        return cleaned


class ConversationResponse(BaseModel):
    id: UUID
    user_id: UUID
    title: str
    created_at: datetime
    updated_at: datetime


class MessageResponse(BaseModel):
    id: UUID
    conversation_id: UUID
    user_id: UUID
    role: Literal["user", "assistant", "system"]
    content: str
    status: Literal["streaming", "completed", "stopped", "error"]
    model: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)
    created_at: datetime
    updated_at: datetime


class ConversationDetailResponse(BaseModel):
    conversation: ConversationResponse
    messages: list[MessageResponse]


class ChatStreamRequest(BaseModel):
    conversation_id: UUID | None = None
    content: str | None = Field(default=None, max_length=32000)
    regenerate: bool = False
    target_message_id: UUID | None = None
    web_search: bool | None = None
    model_overrides: UserModelSettings | None = None
    voice_mode: bool = False
    voice_language: VoiceLanguagePreference | None = None
    stt_language_code: str | None = Field(default=None, max_length=16)
    stt_language_probability: float | None = Field(default=None, ge=0.0, le=1.0)
    client_message_id: str | None = Field(default=None, max_length=128)

    @field_validator("voice_language", mode="before")
    @classmethod
    def normalize_voice_language(cls, v: Any) -> Any:
        if isinstance(v, str):
            cleaned = v.strip().lower()
            return cleaned or None
        return v

    @field_validator("stt_language_code")
    @classmethod
    def normalize_stt_language_code(cls, v: str | None) -> str | None:
        if v is None:
            return None
        cleaned = v.strip()
        return cleaned or None

    @field_validator("client_message_id")
    @classmethod
    def normalize_client_message_id(cls, v: str | None) -> str | None:
        if v is None:
            return None
        cleaned = v.strip()
        return cleaned or None

    @field_validator("content")
    @classmethod
    def normalize_content(cls, v: str | None) -> str | None:
        if v is None:
            return None
        return v.strip()


class ChatEditRequest(BaseModel):
    conversation_id: UUID
    message_id: UUID
    content: str = Field(..., min_length=1, max_length=32000)
    web_search: bool | None = None
    model_overrides: UserModelSettings | None = None
    voice_mode: bool = False
    voice_language: VoiceLanguagePreference | None = None
    stt_language_code: str | None = Field(default=None, max_length=16)
    stt_language_probability: float | None = Field(default=None, ge=0.0, le=1.0)
    client_message_id: str | None = Field(default=None, max_length=128)

    @field_validator("content")
    @classmethod
    def strip_non_blank_content(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Message content cannot be blank.")
        return cleaned

    @field_validator("voice_language", mode="before")
    @classmethod
    def normalize_voice_language(cls, v: Any) -> Any:
        if isinstance(v, str):
            cleaned = v.strip().lower()
            return cleaned or None
        return v

    @field_validator("stt_language_code")
    @classmethod
    def normalize_stt_language_code(cls, v: str | None) -> str | None:
        if v is None:
            return None
        cleaned = v.strip()
        return cleaned or None

    @field_validator("client_message_id")
    @classmethod
    def normalize_client_message_id(cls, v: str | None) -> str | None:
        if v is None:
            return None
        cleaned = v.strip()
        return cleaned or None


class ChatCompletionResponse(BaseModel):
    conversation: ConversationResponse
    user_message: MessageResponse | None = None
    assistant_message: MessageResponse


ChatRequest = ChatStreamRequest
ChatResponse = ChatCompletionResponse


class ChatStopRequest(BaseModel):
    conversation_id: UUID
    message_id: UUID


class ChatStopResponse(BaseModel):
    message_id: UUID
    status: Literal["stopped", "completed", "error", "streaming"]
    content: str
