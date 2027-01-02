from __future__ import annotations

import json
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

PROVIDER_PRESETS: dict[str, dict[str, Any]] = {
    "openai": {
        "label": "OpenAI",
        "base_url": "https://api.openai.com/v1",
        "default_models": ["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini"],
        "requires_api_key": True,
    },
    "openrouter": {
        "label": "OpenRouter",
        "base_url": "https://openrouter.ai/api/v1",
        "default_models": [
            "openai/gpt-4o-mini",
            "anthropic/claude-3.5-sonnet",
            "google/gemini-2.5-flash",
        ],
        "requires_api_key": True,
    },
    "nvidia": {
        "label": "NVIDIA NIM",
        "base_url": "https://integrate.api.nvidia.com/v1",
        "default_models": ["qwen/qwen4-35b-a3b"],
        "requires_api_key": True,
    },
    "ollama": {
        "label": "Ollama (Local)",
        "base_url": "http://localhost:11434/v1",
        "default_models": ["llama3.2", "qwen2.5-coder", "mistral"],
        "requires_api_key": False,
    },
    "gemini": {
        "label": "Google Gemini (OpenAI-compatible)",
        "base_url": "https://generativelanguage.googleapis.com/v1beta/openai",
        "default_models": ["gemini-flash-lite-latest", "gemini-3.5-flash-lite", "gemini-3.5-flash"],
        "requires_api_key": True,
    },
    "custom": {
        "label": "Custom OpenAI-Compatible",
        "base_url": "",
        "default_models": [],
        "requires_api_key": True,
    },
}


@dataclass(frozen=True, repr=False)
class ResolvedProvider:
    """Resolved backend LLM provider configuration (never serialized to client with keys)."""

    id: str
    label: str
    base_url: str
    api_key: str
    models: list[str]
    requires_api_key: bool = True

    def __repr__(self) -> str:
        return f"ResolvedProvider(id={self.id!r}, base_url={self.base_url!r}, models={self.models!r})"


class Settings(BaseSettings):
    """Application settings loaded from environment variables."""

    model_config = SettingsConfigDict(
        env_file=(".env", "../.env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # App
    app_env: str = "development"
    app_name: str = "Z Chatbot API"
    app_version: str = "1.0.0"
    backend_host: str = "0.0.0.0"
    backend_port: int = 8000
    cors_origins: str = "http://localhost:5173,http://localhost:3000"

    # Supabase
    supabase_url: str = ""
    supabase_anon_key: str = ""
    supabase_jwt_secret: SecretStr = SecretStr("")
    supabase_service_role_key: SecretStr = SecretStr("")

    # LLM configuration (F5)
    llm_provider: str = "openai"
    llm_base_url: str = ""
    llm_api_key: SecretStr = SecretStr("")
    llm_default_model: str = "gpt-4o-mini"
    llm_available_models: str = "gpt-4o-mini,gpt-4o,gpt-4.1-mini"
    llm_providers_json: str = ""
    openrouter_api_key: SecretStr = SecretStr("")
    openrouter_base_url: str = "https://openrouter.ai/api/v1"
    openrouter_available_models: str = (
        "openai/gpt-4o-mini,anthropic/claude-3.5-sonnet,google/gemini-2.5-flash"
    )
    nvidia_api_key: SecretStr = SecretStr("")
    nvidia_base_url: str = "https://integrate.api.nvidia.com/v1"
    nvidia_available_models: str = "qwen/qwen4-35b-a3b"
    llm_default_temperature: float = Field(default=0.4, ge=0.0, le=2.0)
    llm_default_max_tokens: int = Field(default=2048, ge=64, le=32768)
    llm_timeout_seconds: float = Field(default=60.0, gt=1.0, le=300.0)
    llm_first_token_timeout_seconds: float = Field(default=5.0, gt=0.01, le=120.0)
    llm_max_retries: int = Field(default=3, ge=0, le=10)
    llm_retry_base_delay_seconds: float = Field(default=1.0, ge=0.0, le=30.0)
    llm_context_window_messages: int = Field(default=20, ge=2, le=100)
    llm_gemini_thinking_level: str = "minimal"
    llm_default_system_prompt: str = (
        "You are Z Chatbot, a helpful, accurate, and honest AI assistant with universal multilingual and code-switching fluency. "
        "Understand and naturally match any language, script, transliteration, regional slang, or mixed-language style (such as Tanglish, Hinglish, Spanglish, or Taglish) while keeping technical terms intact. "
        "For coding and debugging questions, provide clean, working, well-explained code in fenced Markdown blocks. "
        "If you are uncertain or lack verified information, clearly state what you do not know instead of guessing."
    )

    # Rate limits
    rate_limit_chat_per_minute: int = Field(default=20, ge=1, le=1000)
    rate_limit_upload_per_minute: int = Field(default=10, ge=1, le=1000)

    # Release / Module Feature Flags (PRD: each extra module has its own on/off flag)
    feature_memory: bool = False
    feature_documents: bool = False
    feature_feedback: bool = False
    feature_web_search: bool = False
    feature_voice: bool = False
    feature_export: bool = False

    # R2 / R3 future module defaults
    max_upload_size_mb: int = Field(default=10, ge=1, le=100)
    embedding_api_key: SecretStr = SecretStr("")
    embedding_model: str = "gemini-embedding-001"
    embedding_dimensions: int = Field(default=1536, ge=128, le=3072)
    embedding_timeout_seconds: float = Field(default=30.0, gt=2.0, le=120.0)
    embedding_batch_size: int = Field(default=32, ge=1, le=100)
    rag_chunk_size: int = Field(default=900, ge=200, le=4000)
    rag_chunk_overlap: int = Field(default=150, ge=0, le=1000)
    rag_top_k: int = Field(default=5, ge=1, le=20)
    rag_similarity_threshold: float = Field(default=0.55, ge=0.0, le=1.0)
    memory_top_k: int = Field(default=5, ge=1, le=20)
    memory_similarity_threshold: float = Field(default=0.55, ge=0.0, le=1.0)
    document_bucket_name: str = "user-documents"
    web_search_provider: str = ""
    web_search_api_key: SecretStr = SecretStr("")
    web_search_max_results: int = Field(default=5, ge=1, le=10)
    web_search_timeout_seconds: float = Field(default=6.0, gt=1.0, le=60.0)

    # Image Generation & Multimodal Editing (Pollinations / DeepAI / Gemini)
    feature_image_generation: bool = False
    image_provider: str = "auto"  # "auto" | "pollinations" | "deepai" | "gemini"
    pollinations_base_url: str = "https://image.pollinations.ai"
    deepai_api_key: SecretStr = SecretStr("")
    deepai_base_url: str = "https://api.deepai.org/api"
    gemini_image_api_key: SecretStr = SecretStr("")
    image_model: str = "gemini-2.5-flash-image"
    image_available_models: str = (
        "gemini-2.5-flash-image,gemini-3.1-flash-lite-image,gemini-3.1-flash-image,gemini-3-pro-image"
    )
    image_bucket_name: str = "z-generated-images"
    image_max_upload_mb: int = Field(default=10, ge=1, le=20)
    image_timeout_seconds: float = Field(default=60.0, gt=5.0, le=180.0)
    image_signed_url_expiry_seconds: int = Field(default=3600, ge=60, le=86400)

    # ElevenLabs Voice (STT / TTS)
    elevenlabs_api_key: SecretStr = SecretStr("")
    elevenlabs_stt_model: str = "scribe_v2"
    elevenlabs_tts_model: str = "eleven_flash_v2_5"
    elevenlabs_voice_id: str = "Xb7hH8MSUJpSbSDYk0k2"
    elevenlabs_voice_speed_default: float = Field(default=1.0, ge=0.7, le=1.2)
    elevenlabs_voice_stability: float = Field(default=0.55, ge=0.0, le=1.0)
    elevenlabs_voice_similarity: float = Field(default=0.80, ge=0.0, le=1.0)
    elevenlabs_voice_style: float = Field(default=0.10, ge=0.0, le=1.0)
    voice_cache_ttl_seconds: int = Field(default=900, ge=0, le=86400)
    voice_cache_max_entries: int = Field(default=64, ge=0, le=1000)
    voice_max_audio_mb: int = Field(default=10, ge=1, le=25)
    voice_timeout_seconds: float = Field(default=45.0, gt=5.0, le=180.0)

    @property
    def cors_origins_list(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]

    @property
    def available_models_list(self) -> list[str]:
        models = [m.strip() for m in self.llm_available_models.split(",") if m.strip()]
        if self.llm_default_model and self.llm_default_model not in models:
            models.insert(0, self.llm_default_model)
        return models

    @property
    def image_models_list(self) -> list[str]:
        models = [m.strip() for m in self.image_available_models.split(",") if m.strip()]
        if self.image_model and self.image_model not in models:
            models.insert(0, self.image_model)
        return models

    def resolve_deepai_api_key(self) -> str:
        """Resolve DeepAI API key for image generation/editing from backend env."""
        return self.deepai_api_key.get_secret_value().strip()

    def resolve_image_api_key(self) -> str:
        """Resolve the Gemini API key for image generation (reusing backend .env credentials)."""
        explicit = self.gemini_image_api_key.get_secret_value().strip()
        if explicit:
            return explicit
        providers = self.get_providers()
        gemini_provider = providers.get("gemini")
        if gemini_provider and gemini_provider.api_key:
            return gemini_provider.api_key
        return self.llm_api_key.get_secret_value().strip()

    def resolve_embedding_api_key(self) -> str:
        """Resolve the Gemini API key for embeddings (never returned to clients)."""
        explicit = self.embedding_api_key.get_secret_value().strip()
        if explicit:
            return explicit
        providers = self.get_providers()
        gemini_provider = providers.get("gemini")
        if gemini_provider and gemini_provider.api_key:
            return gemini_provider.api_key
        image_key = self.gemini_image_api_key.get_secret_value().strip()
        if image_key:
            return image_key
        if (self.llm_provider or "").strip().lower() == "gemini":
            return self.llm_api_key.get_secret_value().strip()
        return ""

    def resolve_image_provider(self, model: str | None = None) -> str:
        """Determine active image backend ('pollinations', 'deepai', or 'gemini') from explicit model or settings."""
        if model is not None and model.strip():
            model_norm = model.strip().lower()
            if model_norm.startswith("pollinations"):
                return "pollinations"
            if model_norm.startswith("deepai"):
                return "deepai"
            if model_norm.startswith(("gemini", "imagen")):
                return "gemini"

        configured = (self.image_provider or "auto").strip().lower()
        if configured in {"pollinations", "deepai", "gemini"}:
            return configured

        default_norm = (self.image_model or "").strip().lower()
        if default_norm.startswith("pollinations"):
            return "pollinations"
        if default_norm.startswith("deepai"):
            return "deepai"
        if self.resolve_deepai_api_key() and not self.gemini_image_api_key.get_secret_value().strip():
            return "deepai"
        return "gemini"

    @property
    def features_dict(self) -> dict[str, bool]:
        return {
            "memory": self.feature_memory,
            "documents": self.feature_documents,
            "feedback": self.feature_feedback,
            "web_search": self.feature_web_search,
            "voice": self.feature_voice,
            "export": self.feature_export,
        }

    def get_providers(self) -> dict[str, ResolvedProvider]:
        """Build configured LLM providers from environment variables (config-only switching)."""
        providers: dict[str, ResolvedProvider] = {}

        if self.llm_providers_json.strip():
            raw = json.loads(self.llm_providers_json)
            for pid, cfg in raw.items():
                preset = PROVIDER_PRESETS.get(pid, PROVIDER_PRESETS["custom"])
                base_url = str(cfg.get("base_url") or preset["base_url"]).rstrip("/")
                api_key = str(cfg.get("api_key") or "")
                models = [str(m) for m in (cfg.get("models") or preset["default_models"]) if str(m).strip()]
                if base_url:
                    providers[pid] = ResolvedProvider(
                        id=pid,
                        label=str(cfg.get("label") or preset["label"]),
                        base_url=base_url,
                        api_key=api_key,
                        models=models,
                        requires_api_key=bool(cfg.get("requires_api_key", preset["requires_api_key"])),
                    )

        primary_id = (self.llm_provider or "openai").strip().lower()
        preset = PROVIDER_PRESETS.get(primary_id, PROVIDER_PRESETS["custom"])
        resolved_base_url = (self.llm_base_url or preset["base_url"]).strip().rstrip("/")
        primary_models = self.available_models_list or list(preset["default_models"])

        if primary_id not in providers:
            providers[primary_id] = ResolvedProvider(
                id=primary_id,
                label=str(preset["label"]),
                base_url=resolved_base_url,
                api_key=self.llm_api_key.get_secret_value().strip(),
                models=primary_models,
                requires_api_key=bool(preset["requires_api_key"]),
            )

        openrouter_key = self.openrouter_api_key.get_secret_value().strip()
        if openrouter_key and "openrouter" not in providers:
            or_preset = PROVIDER_PRESETS["openrouter"]
            or_models = [
                m.strip()
                for m in self.openrouter_available_models.split(",")
                if m.strip()
            ] or list(or_preset["default_models"])
            or_base_url = (self.openrouter_base_url or str(or_preset["base_url"])).strip().rstrip("/")
            providers["openrouter"] = ResolvedProvider(
                id="openrouter",
                label=str(or_preset["label"]),
                base_url=or_base_url,
                api_key=openrouter_key,
                models=or_models,
                requires_api_key=True,
            )

        nvidia_key = self.nvidia_api_key.get_secret_value().strip()
        if nvidia_key and "nvidia" not in providers:
            nv_preset = PROVIDER_PRESETS["nvidia"]
            nv_models = [
                m.strip()
                for m in self.nvidia_available_models.split(",")
                if m.strip()
            ] or list(nv_preset["default_models"])
            nv_base_url = (self.nvidia_base_url or str(nv_preset["base_url"])).strip().rstrip("/")
            providers["nvidia"] = ResolvedProvider(
                id="nvidia",
                label=str(nv_preset["label"]),
                base_url=nv_base_url,
                api_key=nvidia_key,
                models=nv_models,
                requires_api_key=True,
            )
        return providers

    def resolve_provider(self, provider_id: str | None = None) -> ResolvedProvider:
        providers = self.get_providers()
        requested = (provider_id or self.llm_provider or "openai").strip().lower()
        if requested in providers:
            return providers[requested]
        # Fall back to configured primary provider if unknown provider requested
        primary = (self.llm_provider or "openai").strip().lower()
        return providers[primary]


def _env_mtime() -> float:
    mtimes: list[float] = []
    for candidate in (Path(".env"), Path("../.env")):
        try:
            mtimes.append(candidate.stat().st_mtime)
        except OSError:
            pass
    return max(mtimes, default=0.0)


@lru_cache(maxsize=2)
def _load_settings(_mtime: float) -> Settings:
    return Settings()


def get_settings() -> Settings:
    return _load_settings(_env_mtime())
