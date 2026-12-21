from __future__ import annotations

import asyncio
import logging
import re
from collections.abc import Callable
from contextlib import nullcontext
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote, urlparse

import httpx
from google.genai import errors as genai_errors
from google.genai import types as genai_types

from app.config import Settings
from app.middleware.errors import AppError
from app.services.image_storage_service import ALLOWED_IMAGE_MIME_TYPES, validate_image_bytes
from app.services.llm_service import (
    _default_genai_client_factory,
    _sanitize_error_detail,
    classify_gemini_api_error,
)

logger = logging.getLogger("zchatbot.image_generation")

_DEEPAI_ASPECT_DIMENSIONS: dict[str, tuple[str, str]] = {
    "1:1": ("1024", "1024"),
    "16:9": ("1280", "720"),
    "9:16": ("720", "1280"),
    "4:3": ("1024", "768"),
    "3:4": ("768", "1024"),
}

_DEEPAI_MODEL_VERSIONS: dict[str, str] = {
    "deepai-standard": "standard",
    "deepai-hd": "hd",
    "deepai-genius": "genius",
    "deepai-super-genius": "super_genius",
}

_POLLINATIONS_MODEL_MAP: dict[str, str] = {
    "pollinations-flux": "flux",
    "pollinations-turbo": "turbo",
}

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
    """Handles image generation and editing via Gemini or DeepAI backends."""

    def __init__(
        self,
        settings: Settings,
        genai_client_factory: Callable[[str, int], Any] | None = None,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self.settings = settings
        self.genai_client_factory = genai_client_factory or _default_genai_client_factory
        self.http_client = http_client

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

    def _is_allowed_deepai_output_url(self, raw_url: str) -> bool:
        try:
            parsed = urlparse(raw_url.strip())
            base_parsed = urlparse(self.settings.deepai_base_url.strip())
        except ValueError:
            return False
        if parsed.scheme not in {"https", "http"} or not parsed.hostname:
            return False
        host = parsed.hostname.lower()
        base_host = (base_parsed.hostname or "").lower()
        if parsed.scheme == "http" and host != base_host:
            return False
        if host == "deepai.org" or host.endswith(".deepai.org"):
            return True
        if base_host and (host == base_host or host.endswith(f".{base_host}")):
            return True
        return False

    def _map_deepai_http_error(self, resp: httpx.Response, model: str) -> AppError:
        detail = ""
        try:
            payload = resp.json()
            if isinstance(payload, dict):
                detail = str(payload.get("status") or payload.get("err") or payload.get("error") or "")
        except ValueError:
            detail = resp.text[:240]
        safe_detail = _sanitize_error_detail(detail)
        logger.warning(
            "DeepAI image API error: model=%s status=%s detail=%s",
            model,
            resp.status_code,
            safe_detail[:180],
        )

        if resp.status_code in {401, 403}:
            return AppError(
                status_code=502,
                code="image_auth_error",
                message="DeepAI API authentication failed. Check DEEPAI_API_KEY in backend .env.",
            )
        if resp.status_code == 402:
            return AppError(
                status_code=402,
                code="image_quota_exhausted",
                message=(
                    "DeepAI API requires a Pro membership or active API credits in good standing. "
                    "Please check your DeepAI Dashboard (https://deepai.org/dashboard)."
                ),
            )
        if resp.status_code == 429:
            return AppError(
                status_code=429,
                code="image_rate_limited",
                message="DeepAI image API rate limit reached. Please wait a moment and retry.",
            )
        if resp.status_code in {400, 422}:
            msg = f"DeepAI rejected the image request: {safe_detail[:180]}" if safe_detail else "Invalid DeepAI image request."
            return AppError(status_code=400, code="image_invalid_request", message=msg)
        return AppError(
            status_code=503,
            code="image_service_unavailable",
            message="DeepAI image generation service is temporarily unavailable. Please try again.",
        )

    async def _run_deepai_request(
        self,
        *,
        endpoint: str,
        prompt: str,
        aspect_ratio: str,
        model: str,
        source_bytes: bytes | None = None,
        source_mime: str | None = None,
    ) -> GeneratedImageResult:
        api_key = self.settings.resolve_deepai_api_key()
        if not api_key:
            raise AppError(
                status_code=500,
                code="image_not_configured",
                message="DEEPAI_API_KEY is not configured on the backend.",
            )

        version = _DEEPAI_MODEL_VERSIONS.get(model.strip().lower(), "standard")
        width, height = _DEEPAI_ASPECT_DIMENSIONS.get(aspect_ratio, ("1024", "1024"))
        base = (self.settings.deepai_base_url or "https://api.deepai.org/api").rstrip("/")
        url = f"{base}/{endpoint.lstrip('/')}"
        timeout_seconds = self.settings.image_timeout_seconds
        timeout = httpx.Timeout(timeout_seconds, connect=10.0)
        max_retries = min(self.settings.llm_max_retries, 2)
        base_delay = self.settings.llm_retry_base_delay_seconds

        form_data: dict[str, str] = {
            "text": prompt.strip(),
            "image_generator_version": version,
        }
        if endpoint == "text2img":
            form_data["width"] = width
            form_data["height"] = height
            form_data["grid_size"] = "1"

        files_payload: dict[str, tuple[str, bytes, str]] | None = None
        if source_bytes is not None:
            mime = source_mime or "image/png"
            ext = ALLOWED_IMAGE_MIME_TYPES.get(mime, "png")
            files_payload = {"image": (f"source.{ext}", source_bytes, mime)}

        async with (
            nullcontext(self.http_client)
            if self.http_client is not None
            else httpx.AsyncClient(timeout=timeout)
        ) as client:
            for attempt in range(max_retries + 1):
                try:
                    resp = await client.post(
                        url,
                        headers={"api-key": api_key},
                        data=form_data,
                        files=files_payload,
                        timeout=timeout,
                    )
                except httpx.TimeoutException as exc:
                    logger.warning("DeepAI image request timed out after %.1fs (model=%s)", timeout_seconds, model)
                    raise AppError(
                        status_code=504,
                        code="image_timeout",
                        message="DeepAI image generation timed out. Please try again.",
                    ) from exc
                except httpx.HTTPError as exc:
                    logger.warning("DeepAI network error (%s) on attempt %s", type(exc).__name__, attempt + 1)
                    if attempt < max_retries:
                        await asyncio.sleep(base_delay * (2**attempt))
                        continue
                    raise AppError(
                        status_code=503,
                        code="image_service_unavailable",
                        message="Could not reach DeepAI image service. Please try again.",
                    ) from exc

                if resp.status_code in {429, 500, 502, 503, 504} and attempt < max_retries:
                    await asyncio.sleep(base_delay * (2**attempt))
                    continue

                if resp.status_code >= 400:
                    raise self._map_deepai_http_error(resp, model)

                try:
                    data = resp.json()
                except ValueError as exc:
                    raise AppError(
                        status_code=502,
                        code="image_not_returned",
                        message="DeepAI returned an invalid JSON response.",
                    ) from exc

                output_url = str(data.get("output_url") or "").strip() if isinstance(data, dict) else ""
                if not output_url or not self._is_allowed_deepai_output_url(output_url):
                    raise AppError(
                        status_code=502,
                        code="image_not_returned",
                        message="DeepAI did not return a valid output image URL.",
                    )

                try:
                    img_resp = await client.get(output_url, timeout=timeout, follow_redirects=False)
                    if img_resp.status_code >= 400:
                        raise AppError(
                            status_code=502,
                            code="image_not_returned",
                            message="Failed to download generated image from DeepAI output URL.",
                        )
                    raw_bytes = img_resp.content
                except AppError:
                    raise
                except httpx.TimeoutException as exc:
                    raise AppError(
                        status_code=504,
                        code="image_timeout",
                        message="Downloading generated image from DeepAI timed out.",
                    ) from exc
                except httpx.HTTPError as exc:
                    raise AppError(
                        status_code=502,
                        code="image_not_returned",
                        message="Could not download generated image from DeepAI.",
                    ) from exc

                max_output_bytes = 25 * 1024 * 1024
                validated_mime, _ = validate_image_bytes(
                    raw_bytes,
                    declared_mime=img_resp.headers.get("content-type"),
                    max_bytes=max_output_bytes,
                )
                return GeneratedImageResult(
                    data=raw_bytes,
                    mime_type=validated_mime,
                    model=model,
                    caption=None,
                )

        raise AppError(
            status_code=503,
            code="image_service_unavailable",
            message="DeepAI image service is temporarily unavailable.",
        )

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

    async def _run_pollinations_request(
        self,
        *,
        prompt: str,
        aspect_ratio: str,
        model: str,
    ) -> GeneratedImageResult:
        clean_prompt = prompt.strip()
        if not clean_prompt:
            raise AppError(status_code=400, code="validation_error", message="Image prompt cannot be blank.")

        width, height = _DEEPAI_ASPECT_DIMENSIONS.get(aspect_ratio, ("1024", "1024"))
        upstream_model = _POLLINATIONS_MODEL_MAP.get(model.strip().lower(), "flux")
        base = (self.settings.pollinations_base_url or "https://image.pollinations.ai").rstrip("/")
        url = f"{base}/prompt/{quote(clean_prompt, safe='')}"
        params = {
            "width": width,
            "height": height,
            "model": upstream_model,
            "nologo": "true",
        }
        timeout_seconds = self.settings.image_timeout_seconds
        timeout = httpx.Timeout(timeout_seconds, connect=10.0)
        max_retries = min(self.settings.llm_max_retries, 2)
        base_delay = self.settings.llm_retry_base_delay_seconds

        async with (
            nullcontext(self.http_client)
            if self.http_client is not None
            else httpx.AsyncClient(timeout=timeout)
        ) as client:
            for attempt in range(max_retries + 1):
                try:
                    resp = await client.get(url, params=params, timeout=timeout, follow_redirects=True)
                except httpx.TimeoutException as exc:
                    raise AppError(
                        status_code=504,
                        code="image_timeout",
                        message="Free image generation timed out. Please try again.",
                    ) from exc
                except httpx.HTTPError as exc:
                    logger.warning("Pollinations network error (%s) on attempt %s", type(exc).__name__, attempt + 1)
                    if attempt < max_retries:
                        await asyncio.sleep(base_delay * (2**attempt))
                        continue
                    raise AppError(
                        status_code=503,
                        code="image_service_unavailable",
                        message="Could not reach free Pollinations image service. Please try again.",
                    ) from exc

                if resp.status_code in {429, 500, 502, 503, 504} and attempt < max_retries:
                    await asyncio.sleep(base_delay * (2**attempt))
                    continue

                if resp.status_code == 429:
                    raise AppError(
                        status_code=429,
                        code="image_rate_limited",
                        message="Free image generator rate limit reached. Please wait a moment and retry.",
                    )
                if resp.status_code >= 400:
                    raise AppError(
                        status_code=502,
                        code="image_service_unavailable",
                        message="Free image generator returned an error. Please try again.",
                    )

                validated_mime, _ = validate_image_bytes(
                    resp.content,
                    declared_mime=resp.headers.get("content-type"),
                    max_bytes=25 * 1024 * 1024,
                )
                return GeneratedImageResult(
                    data=resp.content,
                    mime_type=validated_mime,
                    model=model,
                    caption=None,
                )

        raise AppError(
            status_code=503,
            code="image_service_unavailable",
            message="Free image generation service is temporarily unavailable.",
        )

    async def generate_image(
        self,
        *,
        prompt: str,
        aspect_ratio: str = "1:1",
        model: str | None = None,
    ) -> GeneratedImageResult:
        """Generate an image from a natural-language text prompt."""
        resolved_model = self._resolve_model(model)
        provider = self.settings.resolve_image_provider(model)
        if provider == "pollinations":
            poll_model = (
                "pollinations-flux"
                if model is None and not resolved_model.lower().startswith("pollinations")
                else resolved_model
            )
            return await self._run_pollinations_request(
                prompt=prompt,
                aspect_ratio=aspect_ratio,
                model=poll_model,
            )
        if provider == "deepai":
            deepai_model = (
                "deepai-standard"
                if model is None and resolved_model.lower().startswith(("gemini", "imagen"))
                else resolved_model
            )
            return await self._run_deepai_request(
                endpoint="text2img",
                prompt=prompt,
                aspect_ratio=aspect_ratio,
                model=deepai_model,
            )
        return await self._run_image_request(
            contents=prompt.strip(),
            aspect_ratio=aspect_ratio,
            model=resolved_model,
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
        """Edit an input PNG/JPG/WebP image using configured Gemini or DeepAI backend."""
        resolved_model = self._resolve_model(model)
        provider = self.settings.resolve_image_provider(model)
        if provider == "pollinations":
            raise AppError(
                status_code=400,
                code="image_edit_unsupported",
                message=(
                    "Free Pollinations mode supports text-to-image generation only. "
                    "Select a Gemini or DeepAI model with active billing/credits to edit uploaded images."
                ),
            )
        if provider == "deepai":
            deepai_model = (
                "deepai-standard"
                if model is None and resolved_model.lower().startswith(("gemini", "imagen"))
                else resolved_model
            )
            return await self._run_deepai_request(
                endpoint="image-editor",
                prompt=prompt,
                aspect_ratio=aspect_ratio,
                model=deepai_model,
                source_bytes=source_bytes,
                source_mime=source_mime,
            )
        image_part = genai_types.Part.from_bytes(data=source_bytes, mime_type=source_mime)
        contents = [image_part, prompt.strip()]
        return await self._run_image_request(
            contents=contents,
            aspect_ratio=aspect_ratio,
            model=resolved_model,
        )


ImageService = GeminiImageService
