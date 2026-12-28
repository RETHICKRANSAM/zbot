from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Request

from app.auth.dependencies import AuthenticatedUser, get_current_user
from app.config import Settings, get_settings
from app.db.supabase_client import SupabaseUserDB
from app.middleware.errors import AppError
from app.schemas.models import FeatureFlags, SettingsResponse, UpdateSettingsRequest
from app.schemas.voice import SUPPORTED_VOICE_LANGUAGES
from app.services.chat_service import (
    resolve_effective_model_config,
    resolve_effective_voice_config,
)

router = APIRouter(prefix="/api/settings", tags=["settings"])


def _get_db(request: Request, settings: Settings = Depends(get_settings)) -> SupabaseUserDB:
    return SupabaseUserDB(settings=settings, http_client=request.app.state.http_client)


def _clamp_unit_float(raw: Any, default: float) -> float:
    if raw is None:
        return round(max(0.0, min(1.0, float(default))), 2)
    try:
        parsed = float(raw)
    except (TypeError, ValueError):
        parsed = float(default)
    return round(max(0.0, min(1.0, parsed)), 2)


def _format_settings_response(
    user: AuthenticatedUser, profile: dict[str, Any], settings: Settings
) -> SettingsResponse:
    provider, model, temperature, max_tokens, system_prompt = resolve_effective_model_config(
        settings=settings,
        profile=profile,
    )
    voice_cfg = resolve_effective_voice_config(settings=settings, profile=profile)
    profile_settings = profile.get("settings") if isinstance(profile.get("settings"), dict) else {}
    web_search_pref = profile_settings.get("web_search_enabled")
    web_search_enabled = True if web_search_pref is None else bool(web_search_pref)
    memory_pref = profile_settings.get("memory_enabled")
    memory_enabled = True if memory_pref is None else bool(memory_pref)
    auto_speak_pref = profile_settings.get("auto_speak")
    auto_speak = False if auto_speak_pref is None else bool(auto_speak_pref)
    raw_pref_lang = str(profile_settings.get("preferred_language") or "auto").strip().lower()
    preferred_language = raw_pref_lang if raw_pref_lang in SUPPORTED_VOICE_LANGUAGES else "auto"
    voice_stability = _clamp_unit_float(
        profile_settings.get("voice_stability"), settings.elevenlabs_voice_stability
    )
    voice_style = _clamp_unit_float(
        profile_settings.get("voice_style"), settings.elevenlabs_voice_style
    )
    voice_similarity_boost = _clamp_unit_float(
        profile_settings.get("voice_similarity_boost"), settings.elevenlabs_voice_similarity
    )
    theme = profile.get("theme")
    if theme not in {"system", "light", "dark"}:
        theme = "system"
    return SettingsResponse(
        id=user.id,
        email=profile.get("email") or user.email,
        display_name=profile.get("display_name") or user.full_name,
        avatar_url=profile.get("avatar_url") or user.avatar_url,
        theme=theme,
        provider=provider.id,
        model=model,
        temperature=temperature,
        max_tokens=max_tokens,
        system_prompt=system_prompt,
        web_search_enabled=web_search_enabled,
        memory_enabled=memory_enabled,
        auto_speak=auto_speak,
        preferred_language=preferred_language,
        voice_enabled=voice_cfg.voice_enabled,
        voice_id=voice_cfg.voice_id,
        voice_language=voice_cfg.voice_language,
        voice_speed=voice_cfg.voice_speed,
        voice_stability=voice_stability,
        voice_style=voice_style,
        voice_similarity_boost=voice_similarity_boost,
        voice_auto_detect=voice_cfg.voice_auto_detect,
        features=FeatureFlags(**settings.features_dict),
    )


@router.get("", response_model=SettingsResponse)
async def read_settings(
    user: AuthenticatedUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    db: SupabaseUserDB = Depends(_get_db),
) -> SettingsResponse:
    """Get the authenticated user's saved settings merged with backend defaults."""
    profile = await db.get_or_create_profile(user)
    return _format_settings_response(user, profile, settings)


@router.patch("", response_model=SettingsResponse)
async def update_settings(
    body: UpdateSettingsRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    db: SupabaseUserDB = Depends(_get_db),
) -> SettingsResponse:
    """Update theme, display name, and configurable LLM parameters."""
    profile = await db.get_or_create_profile(user)
    existing_model_settings = (
        dict(profile["settings"]) if isinstance(profile.get("settings"), dict) else {}
    )

    providers = settings.get_providers()
    if body.provider is not None:
        normalized_provider = body.provider.strip().lower()
        if normalized_provider not in providers:
            raise AppError(
                status_code=400,
                code="invalid_provider",
                message="Selected provider is not configured on the server.",
            )
        existing_model_settings["provider"] = normalized_provider

    active_provider = settings.resolve_provider(existing_model_settings.get("provider"))
    if body.model is not None:
        cleaned_model = body.model.strip()
        if active_provider.models and cleaned_model not in active_provider.models:
            raise AppError(
                status_code=400,
                code="invalid_model",
                message=f"Model '{cleaned_model}' is not enabled for provider '{active_provider.label}'.",
            )
        existing_model_settings["model"] = cleaned_model
    elif body.provider is not None and active_provider.models:
        # Reset model to valid model on newly chosen provider if previous model doesn't belong to it
        current_model = existing_model_settings.get("model")
        if current_model not in active_provider.models:
            existing_model_settings["model"] = active_provider.models[0]

    if body.temperature is not None:
        existing_model_settings["temperature"] = body.temperature
    if body.max_tokens is not None:
        existing_model_settings["max_tokens"] = body.max_tokens
    if body.system_prompt is not None:
        existing_model_settings["system_prompt"] = body.system_prompt.strip()
    if body.web_search_enabled is not None:
        existing_model_settings["web_search_enabled"] = body.web_search_enabled
    if body.memory_enabled is not None:
        existing_model_settings["memory_enabled"] = body.memory_enabled
    if body.auto_speak is not None:
        existing_model_settings["auto_speak"] = body.auto_speak
    if body.preferred_language is not None:
        existing_model_settings["preferred_language"] = body.preferred_language
    if body.voice_enabled is not None:
        existing_model_settings["voice_enabled"] = body.voice_enabled
    if body.voice_id is not None:
        existing_model_settings["voice_id"] = body.voice_id
    if body.voice_language is not None:
        existing_model_settings["voice_language"] = body.voice_language
    if body.voice_speed is not None:
        existing_model_settings["voice_speed"] = round(float(body.voice_speed), 2)
    if body.voice_stability is not None:
        existing_model_settings["voice_stability"] = round(float(body.voice_stability), 2)
    if body.voice_style is not None:
        existing_model_settings["voice_style"] = round(float(body.voice_style), 2)
    if body.voice_similarity_boost is not None:
        existing_model_settings["voice_similarity_boost"] = round(float(body.voice_similarity_boost), 2)
    if body.voice_auto_detect is not None:
        existing_model_settings["voice_auto_detect"] = body.voice_auto_detect

    profile_updates: dict[str, Any] = {"settings": existing_model_settings}
    if body.theme is not None:
        profile_updates["theme"] = body.theme
    if body.display_name is not None:
        profile_updates["display_name"] = body.display_name.strip() or None
    if body.avatar_url is not None:
        profile_updates["avatar_url"] = body.avatar_url

    updated = await db.update_profile(user, profile_updates)
    return _format_settings_response(user, updated, settings)
