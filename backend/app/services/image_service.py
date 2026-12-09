from __future__ import annotations

import asyncio
import logging
import re
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from google.genai import errors as genai_errors
from google.genai import types as genai_types

from app.config import Settings
from app.middleware.errors import AppError
from app.services.image_storage_service import validate_image_bytes
from app.services.llm_service import (
    _default_genai_client_factory,
    _sanitize_error_detail,
    classify_gemini_api_error,
)

logger = logging.getLogger("zchatbot.image_generation")

_CODE_OR_CONCEPT_GUARD = re.compile(
    r"^\s*(?:explain|what\s+is|what\s+are|how\s+do|how\s+does|how\s+to|why\s+do|why\s+does|"
    r"tell\s+me\s+about|describe\s+how|write\s+(?:a\s+|an\s+)?(?:python|js|javascript|typescript|"
    r"java|c\+\+|html|css|sql|code|program|script|function|class|component|react)|build\s+a\s+docker|"
    r"fix\s|debug\s)",
    re.IGNORECASE,
)

_TECHNICAL_IMAGE_TERM_GUARD = re.compile(
    r"\b(?:docker\s+image|iso\s+image|disk\s+image|container\s+image|vm\s+image|image\s+tag|"
    r"react\s+component|python\s+script|html\s+code|css\s+style|svg\s+code|matplotlib|turtle|"
    r"graphviz|mermaid)\b",
    re.IGNORECASE,
)

_IMAGE_VERB_NOUN_PATTERN = re.compile(
    r"^\s*(?:please\s+|can\s+you\s+|could\s+you\s+|would\s+you\s+|i\s+want\s+(?:you\s+)?to\s+|"
    r"help\s+me\s+)?(?:create|generate|make|draw|paint|sketch|render|design|produce|illustrate)\s+"
    r"(?:me\s+)?(?:(?:a|an|some|the)\s+)?(?:[a-z0-9-]+\s+){0,4}?"
    r"(?:image|images|picture|pictures|pic|pics|photo|photos|photograph|photographs|"
    r"illustration|illustrations|artwork|drawing|painting|sketch|wallpaper|poster|portrait|"
    r"avatar|logo|icon|scene|scenary|scenery)\b",
    re.IGNORECASE,
)

_DIRECT_DRAW_PATTERN = re.compile(
    r"^\s*(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:draw|paint|sketch|illustrate)\s+"
    r"(?:me\s+)?(?:a|an|the)\s+\S+",
    re.IGNORECASE,
)

_SHOW_ME_IMAGE_PATTERN = re.compile(
    r"^\s*(?:please\s+|can\s+you\s+)?show\s+me\s+(?:a|an)\s+"
    r"(?:image|picture|photo|illustration|drawing)\s+of\b",
    re.IGNORECASE,
)


def is_image_generation_request(prompt: str) -> bool:
    """Detect whether a chat prompt explicitly asks to generate/draw an image."""
    cleaned = (prompt or "").strip()
    if not cleaned:
        return False
    if _CODE_OR_CONCEPT_GUARD.search(cleaned) or _TECHNICAL_IMAGE_TERM_GUARD.search(cleaned):
        return False
    return bool(
        _IMAGE_VERB_NOUN_PATTERN.search(cleaned)
        or _DIRECT_DRAW_PATTERN.search(cleaned)
        or _SHOW_ME_IMAGE_PATTERN.search(cleaned)
    )


@dataclass(frozen=True)
class GeneratedImageResult:
    """Validated binary image output returned by Gemini multimodal image generation/editing."""

    data: bytes
    mime_type: str
    model: str
    caption: str | None = None


class GeminiImageService:
    """Handles Gemini text-to-image generation and multimodal image-to-image editing."""

    def __init__(
        self,
        settings: Settings,
        genai_client_factory: Callable[[str, int], Any] | None = None,
    ) -> None:
        self.settings = settings
        self.genai_client_factory = genai_client_factory or _default_genai_client_factory

    def _resolve_model(self, requested_model: str | None) -> str:
        candidate = (requested_model or self.settings.image_model or "").strip()
        if not candidate:
            raise AppError(
                status_code=400,
                code="unsupported_image_model",
                message="No image generation model is configured in IMAGE_MODEL.",
            )
        allowed = self.settings.image_models_list
        if allowed and candidate not in allowed:
            raise AppError(
                status_code=400,
                code="unsupported_image_model",
                message=f"Image model '{candidate}' is not enabled on this server.",
            )
        return candidate

    def _extract_image_from_response(self, response: Any, model: str) -> GeneratedImageResult:
        candidates = getattr(response, "candidates", None) or []
        text_notes: list[str] = []
        image_bytes: bytes | None = None
        image_mime: str | None = None

        for candidate in candidates:
            content = getattr(candidate, "content", None)
            parts = getattr(content, "parts", None) or []
            for part in parts:
                if getattr(part, "thought", False):
                    continue
                inline = getattr(part, "inline_data", None)
                if inline and getattr(inline, "data", None) and image_bytes is None:
                    raw = inline.data
                    if isinstance(raw, (bytes, bytearray)):
                        validated_mime, _ = validate_image_bytes(
                            bytes(raw),
                            declared_mime=getattr(inline, "mime_type", None),
                            max_bytes=25 * 1024 * 1024,
                        )
                        image_bytes = bytes(raw)
                        image_mime = validated_mime
                part_text = getattr(part, "text", None)
                if isinstance(part_text, str) and part_text.strip():
                    text_notes.append(part_text.strip())

        if not image_bytes or not image_mime:
            detail_hint = ""
            if text_notes:
                detail_hint = f" Model response: {_sanitize_error_detail(' '.join(text_notes))[:160]}"
            raise AppError(
                status_code=502,
                code="image_not_returned",
                message=f"The Gemini model did not return an image for this prompt.{detail_hint}",
            )

        caption = " ".join(text_notes).strip()[:500] if text_notes else None
        return GeneratedImageResult(data=image_bytes, mime_type=image_mime, model=model, caption=caption)

    def _map_gemini_image_error(self, exc: genai_errors.APIError, model: str) -> AppError:
        info = classify_gemini_api_error(exc)
        logger.warning(
            "Gemini image API error: model=%s http_code=%s api_status=%s category=%s detail=%s",
            model,
            info.http_code,
            info.api_status,
            info.category,
            info.safe_log_detail,
        )

        if info.category == "auth_error":
            return AppError(
                status_code=502,
                code="image_auth_error",
                message="Gemini API authentication failed. Check LLM_API_KEY in backend .env.",
            )
        if info.category == "quota_exhausted":
            return AppError(
                status_code=429,
                code="image_quota_exhausted",
                message=(
                    "Gemini image generation quota exhausted (free tier limit is 0 for image models). "
                    "Enable billing / Tier 1 in Google AI Studio or configure an accessible IMAGE_MODEL."
                ),
            )
        if info.category in {"billing_restricted", "permission_error"}:
            return AppError(
                status_code=403,
                code="image_permission_denied",
                message=f"Your Gemini API project does not have permission or billing enabled for '{model}'.",
            )
        if info.category == "unsupported_model":
            return AppError(
                status_code=400,
                code="unsupported_image_model",
                message=f"Image model '{model}' is unavailable or does not support image generation.",
            )
        if info.category == "bad_request":
            return AppError(
                status_code=400,
                code="image_invalid_request",
                message=info.user_message,
            )
        if info.category == "rate_limited":
            return AppError(
                status_code=429,
                code="image_rate_limited",
                message="Gemini image API rate limit reached. Please wait a moment and retry.",
            )
        return AppError(
            status_code=503,
            code="image_service_unavailable",
            message="Gemini image generation service is temporarily unavailable. Please try again.",
        )

    async def _run_image_request(
        self,
        *,
        contents: Any,
        aspect_ratio: str,
        model: str | None,
    ) -> GeneratedImageResult:
        api_key = self.settings.resolve_image_api_key()
        if not api_key:
            raise AppError(
                status_code=500,
                code="image_not_configured",
                message="Gemini API key is not configured on the backend.",
            )

        resolved_model = self._resolve_model(model)
        timeout_seconds = self.settings.image_timeout_seconds
        client = self.genai_client_factory(api_key, int(timeout_seconds * 1000))

        config = genai_types.GenerateContentConfig(
            response_modalities=["IMAGE", "TEXT"],
            image_config=genai_types.ImageConfig(aspect_ratio=aspect_ratio),
        )

        max_retries = min(self.settings.llm_max_retries, 2)
        base_delay = self.settings.llm_retry_base_delay_seconds

        for attempt in range(max_retries + 1):
            try:
                response = await asyncio.wait_for(
                    client.aio.models.generate_content(
                        model=resolved_model,
                        contents=contents,
                        config=config,
                    ),
                    timeout=timeout_seconds,
                )
                return self._extract_image_from_response(response, resolved_model)

            except genai_errors.APIError as exc:
                info = classify_gemini_api_error(exc)
                if info.should_retry and attempt < max_retries:
                    await asyncio.sleep(base_delay * (2**attempt))
                    continue
                raise self._map_gemini_image_error(exc, resolved_model) from exc

            except asyncio.TimeoutError as exc:
                logger.warning("Gemini image request timed out after %.1fs (model=%s)", timeout_seconds, resolved_model)
                raise AppError(
                    status_code=504,
                    code="image_timeout",
                    message="Image generation timed out. Please try again.",
                ) from exc

            except AppError:
                raise

            except Exception as exc:
                logger.warning("Unexpected Gemini image failure: %s", type(exc).__name__)
                raise AppError(
                    status_code=502,
                    code="image_generation_failed",
                    message="Image generation failed unexpectedly.",
                ) from exc

        raise AppError(
            status_code=503,
            code="image_service_unavailable",
            message="Gemini image service is temporarily unavailable.",
        )

    async def generate_image(
        self,
        *,
        prompt: str,
        aspect_ratio: str = "1:1",
        model: str | None = None,
    ) -> GeneratedImageResult:
        """Generate an image from a natural-language text prompt."""
        return await self._run_image_request(
            contents=prompt.strip(),
            aspect_ratio=aspect_ratio,
            model=model,
        )

    async def edit_image(
        self,
        *,
        source_bytes: bytes,
        source_mime: str,
        prompt: str,
        aspect_ratio: str = "1:1",
        model: str | None = None,
    ) -> GeneratedImageResult:
        """Edit an input PNG/JPG/WebP image using Gemini multimodal image input + image output."""
        image_part = genai_types.Part.from_bytes(data=source_bytes, mime_type=source_mime)
        contents = [image_part, prompt.strip()]
        return await self._run_image_request(
            contents=contents,
            aspect_ratio=aspect_ratio,
            model=model,
        )
