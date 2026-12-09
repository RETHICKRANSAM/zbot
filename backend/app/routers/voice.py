from __future__ import annotations

import re

from fastapi import APIRouter, Depends, File, Form, Request, UploadFile
from fastapi.responses import StreamingResponse

from app.auth.dependencies import AuthenticatedUser, get_current_user
from app.config import Settings, get_settings
from app.middleware.errors import AppError
from app.middleware.rate_limit import enforce_chat_rate_limit, enforce_upload_rate_limit
from app.schemas.voice import VoiceSynthesizeRequest, VoiceTranscribeResponse
from app.services.voice_service import ElevenLabsVoiceService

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


@router.post("/transcribe", response_model=VoiceTranscribeResponse)
async def transcribe_voice(
    request: Request,
    file: UploadFile = File(...),
    language_code: str | None = Form(default=None),
    model_id: str | None = Form(default=None),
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

    audio_stream = await voice_service.synthesize_stream(
        text=body.text,
        voice_id=body.voice_id,
        model_id=body.model_id,
        language_code=body.language_code,
    )
    return StreamingResponse(
        audio_stream,
        media_type="audio/mpeg",
        headers={
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )
