from __future__ import annotations

from fastapi import APIRouter, Depends

from app.config import Settings, get_settings
from app.schemas.images import SUPPORTED_ASPECT_RATIOS
from app.schemas.models import (
    FeatureFlags,
    HealthResponse,
    PublicConfigResponse,
    PublicProviderInfo,
)
from app.schemas.voice import (
    CURATED_PREMADE_VOICES,
    DEFAULT_CURATED_VOICE_ID,
    SUPPORTED_VOICE_LANGUAGES,
    VoiceOption,
)

router = APIRouter(prefix="/api", tags=["system"])


@router.get("/health", response_model=HealthResponse)
async def health_check(settings: Settings = Depends(get_settings)) -> HealthResponse:
    """Service liveness endpoint."""
    return HealthResponse(status="ok", app=settings.app_name, version=settings.app_version)


@router.get("/config", response_model=PublicConfigResponse)
async def get_public_config(settings: Settings = Depends(get_settings)) -> PublicConfigResponse:
    """Return non-secret runtime configuration, available models, and feature flags."""
    providers = [
        PublicProviderInfo(id=p.id, label=p.label, models=p.models)
        for p in settings.get_providers().values()
    ]
    default_voice_id = (
        (settings.elevenlabs_voice_id or DEFAULT_CURATED_VOICE_ID).strip()
        or DEFAULT_CURATED_VOICE_ID
    )
    return PublicConfigResponse(
        app_name=settings.app_name,
        default_provider=settings.llm_provider.strip().lower(),
        default_model=settings.llm_default_model,
        default_temperature=settings.llm_default_temperature,
        default_max_tokens=settings.llm_default_max_tokens,
        default_system_prompt=settings.llm_default_system_prompt,
        providers=providers,
        features=FeatureFlags(**settings.features_dict),
        image_generation_enabled=settings.feature_image_generation,
        default_image_model=settings.image_model,
        image_models=settings.image_models_list,
        image_aspect_ratios=list(SUPPORTED_ASPECT_RATIOS),
        default_voice_id=default_voice_id,
        default_voice_language="auto",
        default_voice_speed=settings.elevenlabs_voice_speed_default,
        voice_languages=list(SUPPORTED_VOICE_LANGUAGES),
        voice_options=[VoiceOption(**voice) for voice in CURATED_PREMADE_VOICES],
    )
