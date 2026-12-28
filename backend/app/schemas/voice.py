from __future__ import annotations

import re
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

_SAFE_IDENTIFIER_PATTERN = re.compile(r"^[A-Za-z0-9._-]+$")
_LANGUAGE_CODE_PATTERN = re.compile(r"^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})?$")
DEFAULT_CURATED_VOICE_ID = "Xb7hH8MSUJpSbSDYk0k2"
SUPPORTED_VOICE_LANGUAGES: tuple[str, ...] = (
    "auto",
    "english",
    "tamil",
    "tanglish",
    "hindi",
    "telugu",
    "malayalam",
    "kannada",
    "bengali",
    "marathi",
    "gujarati",
    "punjabi",
    "odia",
    "assamese",
    "urdu",
)
_NAMED_LANGUAGE_PREFERENCES = frozenset(SUPPORTED_VOICE_LANGUAGES)
VoiceLanguagePreference = Literal[
    "auto",
    "english",
    "tamil",
    "tanglish",
    "hindi",
    "telugu",
    "malayalam",
    "kannada",
    "bengali",
    "marathi",
    "gujarati",
    "punjabi",
    "odia",
    "assamese",
    "urdu",
]

# Verified 200-OK ElevenLabs premade voices (see #81 live probe; excludes 402 paid-only & broken IDs).
CURATED_PREMADE_VOICES: tuple[dict[str, Any], ...] = (
    {
        "id": "Xb7hH8MSUJpSbSDYk0k2",
        "name": "Alice",
        "accent": "British",
        "gender": "female",
        "category": "premade",
        "description": "Clear, engaging educator voice with verified Tamil, Tanglish, Hindi, and English pronunciation.",
        "recommended_for": "Auto / Tamil / Tanglish / English",
    },
    {
        "id": "SAz9YHcvj6GT2YYXdXww",
        "name": "River",
        "accent": "American",
        "gender": "neutral",
        "category": "premade",
        "description": "Relaxed, balanced conversational voice with clean Tamil and English clarity.",
        "recommended_for": "Tamil / Tanglish / Calm Chat",
    },
    {
        "id": "EXAVITQu4vr4xnSDxMaL",
        "name": "Sarah",
        "accent": "American",
        "gender": "female",
        "category": "premade",
        "description": "Warm, reassuring, expressive voice well-suited for English and Hindi conversations.",
        "recommended_for": "English / Conversational",
    },
    {
        "id": "JBFqnCBsd6RMkjVDRZzb",
        "name": "George",
        "accent": "British",
        "gender": "male",
        "category": "premade",
        "description": "Warm, articulate storyteller ideal for structured explanations and narration.",
        "recommended_for": "English / Storytelling",
    },
    {
        "id": "onwK4e9ZLuTAKqWW03F9",
        "name": "Daniel",
        "accent": "British",
        "gender": "male",
        "category": "premade",
        "description": "Steady, authoritative presenter with crisp technical articulation.",
        "recommended_for": "English / Technical",
    },
    {
        "id": "nPczCjzI2devNBz1zQrb",
        "name": "Brian",
        "accent": "American",
        "gender": "male",
        "category": "premade",
        "description": "Deep, resonant, comforting voice for calm long-form reading.",
        "recommended_for": "English / Hindi / Narration",
    },
    {
        "id": "cgSgspJ2msm6clMCkdW9",
        "name": "Jessica",
        "accent": "American",
        "gender": "female",
        "category": "premade",
        "description": "Playful, bright, expressive voice suited for lively assistant replies.",
        "recommended_for": "English / Conversational",
    },
    {
        "id": "CwhRBWXzGAHq8TQ4Fs17",
        "name": "Roger",
        "accent": "American",
        "gender": "male",
        "category": "premade",
        "description": "Laid-back, natural conversational tone for everyday Q&A.",
        "recommended_for": "English / Casual Chat",
    },
    {
        "id": "TX3LPaxmHKxFdv7VOQHJ",
        "name": "Liam",
        "accent": "American",
        "gender": "male",
        "category": "premade",
        "description": "Energetic, upbeat voice well-suited for step-by-step tutorials.",
        "recommended_for": "English / Tutorials",
    },
    {
        "id": "pqHfZKP75CvOlQylNhV4",
        "name": "Bill",
        "accent": "American",
        "gender": "male",
        "category": "premade",
        "description": "Mature, balanced, documentary-style voice for clear summaries.",
        "recommended_for": "English / Briefings",
    },
    {
        "id": "XrExE9yKIg1WjnnlVkGX",
        "name": "Matilda",
        "accent": "American",
        "gender": "female",
        "category": "premade",
        "description": "Warm, knowledgeable, clear voice for learning and explanations.",
        "recommended_for": "English / Learning",
    },
    {
        "id": "FGY2WhTYpPnrIDTdsKH5",
        "name": "Laura",
        "accent": "American",
        "gender": "female",
        "category": "premade",
        "description": "Crisp, sunny, approachable voice for quick conversational replies.",
        "recommended_for": "English / Quick Replies",
    },
)


def _validate_optional_identifier(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = value.strip()
    if not cleaned:
        return None
    if not _SAFE_IDENTIFIER_PATTERN.match(cleaned):
        raise ValueError("Identifier contains unsupported characters.")
    return cleaned


def _normalize_optional_voice_language(value: Any) -> str | None:
    if value is None:
        return None
    if isinstance(value, str):
        cleaned = value.strip().lower()
        return cleaned or None
    return value


class VoiceOption(BaseModel):
    """Curated public metadata for a verified ElevenLabs voice."""

    id: str
    name: str
    accent: str
    gender: str | None = None
    category: str = "premade"
    description: str
    recommended_for: str


class VoiceCatalogResponse(BaseModel):
    """Available curated ElevenLabs voices and supported language preferences."""

    default_voice_id: str = DEFAULT_CURATED_VOICE_ID
    voices: list[VoiceOption]
    languages: list[str] = Field(default_factory=lambda: list(SUPPORTED_VOICE_LANGUAGES))
    source: str = "curated"


class VoiceTranscribeResponse(BaseModel):
    """Structured speech-to-text transcription response."""

    text: str
    language_code: str | None = None
    language_probability: float | None = None
    audio_duration_secs: float | None = None
    model_id: str
    detected_style: str | None = None
    detected_languages: list[str] = Field(default_factory=list)
    speech_detected: bool = True


class VoiceSynthesizeRequest(BaseModel):
    """Request payload to synthesize assistant text into spoken MP3 audio."""

    text: str = Field(..., min_length=1, max_length=10000)
    voice_id: str | None = Field(default=None, max_length=128)
    model_id: str | None = Field(default=None, max_length=128)
    language_code: str | None = Field(default=None, max_length=16)
    voice_language: VoiceLanguagePreference | None = None
    speed: float | None = Field(default=None, ge=0.7, le=1.2)
    stability: float | None = Field(default=None, ge=0.0, le=1.0)
    similarity_boost: float | None = Field(default=None, ge=0.0, le=1.0)
    style: float | None = Field(default=None, ge=0.0, le=1.0)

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
        return _validate_optional_identifier(value)

    @field_validator("voice_language", mode="before")
    @classmethod
    def normalize_voice_language(cls, value: Any) -> Any:
        return _normalize_optional_voice_language(value)

    @field_validator("language_code")
    @classmethod
    def validate_optional_language_code(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            return None
        if cleaned.lower() not in _NAMED_LANGUAGE_PREFERENCES and not _LANGUAGE_CODE_PATTERN.match(cleaned):
            raise ValueError("Invalid language_code format.")
        return cleaned


class VoicePreviewRequest(BaseModel):
    """Request payload to synthesize a short sample preview for a voice & language."""

    voice_id: str | None = Field(default=None, max_length=128)
    model_id: str | None = Field(default=None, max_length=128)
    voice_language: VoiceLanguagePreference = Field(default="auto")
    speed: float | None = Field(default=None, ge=0.7, le=1.2)

    @field_validator("voice_id", "model_id")
    @classmethod
    def validate_optional_identifier(cls, value: str | None) -> str | None:
        return _validate_optional_identifier(value)

    @field_validator("voice_language", mode="before")
    @classmethod
    def normalize_voice_language(cls, value: Any) -> Any:
        normalized = _normalize_optional_voice_language(value)
        return normalized if normalized is not None else "auto"
