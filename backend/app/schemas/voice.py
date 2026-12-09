from __future__ import annotations

import re

from pydantic import BaseModel, Field, field_validator

_SAFE_IDENTIFIER_PATTERN = re.compile(r"^[A-Za-z0-9._-]+$")
_LANGUAGE_CODE_PATTERN = re.compile(r"^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})?$")


class VoiceTranscribeResponse(BaseModel):
    """Structured speech-to-text transcription response."""

    text: str
    language_code: str | None = None
    language_probability: float | None = None
    audio_duration_secs: float | None = None
    model_id: str


class VoiceSynthesizeRequest(BaseModel):
    """Request payload to synthesize assistant text into spoken MP3 audio."""

    text: str = Field(..., min_length=1, max_length=10000)
    voice_id: str | None = Field(default=None, max_length=128)
    model_id: str | None = Field(default=None, max_length=128)
    language_code: str | None = Field(default=None, max_length=16)

    @field_validator("text")
    @classmethod
    def validate_non_blank_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Text for speech synthesis cannot be blank.")
        return cleaned

    @field_validator("voice_id", "model_id")
    @classmethod
    def validate_optional_identifier(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            return None
        if not _SAFE_IDENTIFIER_PATTERN.match(cleaned):
            raise ValueError("Identifier contains unsupported characters.")
        return cleaned

    @field_validator("language_code")
    @classmethod
    def validate_optional_language_code(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            return None
        if not _LANGUAGE_CODE_PATTERN.match(cleaned):
            raise ValueError("Invalid language_code format.")
        return cleaned
