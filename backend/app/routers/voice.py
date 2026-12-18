from __future__ import annotations

import re

from fastapi import APIRouter, Depends, File, Form, Request, UploadFile
from fastapi.responses import StreamingResponse

from app.auth.dependencies import AuthenticatedUser, get_current_user
from app.config import Settings, get_settings
from app.middleware.errors import AppError
from app.middleware.rate_limit import enforce_chat_rate_limit, enforce_upload_rate_limit
from app.schemas.voice import (
    SUPPORTED_VOICE_LANGUAGES,
    VoiceCatalogResponse,
    VoicePreviewRequest,
    VoiceSynthesizeRequest,
    VoiceTranscribeResponse,
)
from app.services.voice_service import ElevenLabsVoiceService, get_or_create_voice_cache

router = APIRouter(prefix="/api/voice", tags=["voice"])

_SAFE_MODEL_PATTERN = re.compile(r"^[A-Za-z0-9._-]+$")
_SAFE_LANG_PATTERN = re.compile(r"^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})?$")


def _ensure_voice_enabled(settings: Settings) -> None:
    if not settings.feature_voice:
        raise AppError(
            status_code=403,
            code="feature_disabled",
            message="Voice features are currently disabled on the server.",
        )


def _get_voice_service(
    request: Request,
    settings: Settings = Depends(get_settings),
) -> ElevenLabsVoiceService:
    client_factory = getattr(request.app.state, "voice_client_factory", None) or getattr(
        request.app.state, "elevenlabs_client_factory", None
    )
    http_client = getattr(request.app.state, "http_client", None)
    return ElevenLabsVoiceService(
        settings=settings,
        client_factory=client_factory,
        http_client=http_client,
    )


@router.get("/voices", response_model=VoiceCatalogResponse)
async def list_voices(
    _user: AuthenticatedUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    voice_service: ElevenLabsVoiceService = Depends(_get_voice_service),
) -> VoiceCatalogResponse:
    """List verified curated premade voices and supported voice language preferences."""
    _ensure_voice_enabled(settings)
    return await voice_service.list_curated_voices()


@router.post("/preview")
async def preview_voice(
    request: Request,
    body: VoicePreviewRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    voice_service: ElevenLabsVoiceService = Depends(_get_voice_service),
) -> StreamingResponse:
    """Synthesize a short MP3 sample phrase for voice/speed preview in settings."""
    _ensure_voice_enabled(settings)
    enforce_chat_rate_limit(request, user.id, settings.rate_limit_chat_per_minute)
    cache = get_or_create_voice_cache(request.app.state, settings)

    audio_stream = await voice_service.synthesize_preview(
        voice_id=body.voice_id,
        model_id=body.model_id,
        voice_language=body.voice_language,
        speed=body.speed,
        cache=cache,
    )
    return StreamingResponse(
        audio_stream,
        media_type="audio/mpeg",
        headers={
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.post("/transcribe", response_model=VoiceTranscribeResponse)
async def transcribe_voice(
    request: Request,
    file: UploadFile = File(...),
    language_code: str | None = Form(default=None),
    model_id: str | None = Form(default=None),
    auto_detect: bool | None = Form(default=None),
    voice_language: str | None = Form(default=None),
    user: AuthenticatedUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    voice_service: ElevenLabsVoiceService = Depends(_get_voice_service),
) -> VoiceTranscribeResponse:
    """Transcribe an uploaded audio recording in memory via ElevenLabs Scribe STT."""
    _ensure_voice_enabled(settings)
    enforce_upload_rate_limit(request, user.id, settings.rate_limit_upload_per_minute)

    clean_lang = language_code.strip() if language_code and language_code.strip() else None
    if clean_lang and not _SAFE_LANG_PATTERN.match(clean_lang):
        raise AppError(
            status_code=400,
            code="validation_error",
            message="Invalid language_code format.",
        )

    clean_voice_lang = voice_language.strip().lower() if voice_language and voice_language.strip() else None
    if clean_voice_lang and clean_voice_lang not in SUPPORTED_VOICE_LANGUAGES:
        raise AppError(
            status_code=400,
            code="validation_error",
            message="Invalid voice_language value.",
        )

    clean_model = model_id.strip() if model_id and model_id.strip() else None
    if clean_model and not _SAFE_MODEL_PATTERN.match(clean_model):
        raise AppError(
            status_code=400,
            code="validation_error",
            message="Invalid model_id format.",
        )

    max_bytes = max(1, settings.voice_max_audio_mb) * 1024 * 1024
    raw_bytes = await file.read(max_bytes + 1)

    return await voice_service.transcribe_audio(
        data=raw_bytes,
        filename=file.filename,
        declared_mime=file.content_type,
        language_code=clean_lang,
        model_id=clean_model,
        auto_detect=auto_detect,
        voice_language=clean_voice_lang,
    )


@router.post("/synthesize")
async def synthesize_voice(
    request: Request,
    body: VoiceSynthesizeRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    voice_service: ElevenLabsVoiceService = Depends(_get_voice_service),
) -> StreamingResponse:
    """Synthesize assistant text to MP3 speech via ElevenLabs streaming TTS."""
    _ensure_voice_enabled(settings)
    enforce_chat_rate_limit(request, user.id, settings.rate_limit_chat_per_minute)
    cache = get_or_create_voice_cache(request.app.state, settings)

    audio_stream = await voice_service.synthesize_stream(
        text=body.text,
        voice_id=body.voice_id,
        model_id=body.model_id,
        language_code=body.language_code,
        voice_language=body.voice_language,
        speed=body.speed,
        stability=body.stability,
        similarity_boost=body.similarity_boost,
        style=body.style,
        user_id=user.id,
        cache=cache,
        cache_scope="tts",
    )
    return StreamingResponse(
        audio_stream,
        media_type="audio/mpeg",
        headers={
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )
