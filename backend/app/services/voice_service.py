from __future__ import annotations

import asyncio
import inspect
import logging
import re
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from typing import Any

import httpx
from elevenlabs import AsyncElevenLabs
from elevenlabs.core.api_error import ApiError

from app.config import Settings
from app.middleware.errors import AppError
from app.schemas.voice import VoiceTranscribeResponse

logger = logging.getLogger("zchatbot.voice")

DEFAULT_TTS_OUTPUT_FORMAT = "mp3_44100_128"

ALLOWED_AUDIO_MIME_TO_FAMILY: dict[str, str] = {
    "audio/webm": "webm",
    "video/webm": "webm",
    "audio/wav": "wav",
    "audio/wave": "wav",
    "audio/x-wav": "wav",
    "audio/vnd.wave": "wav",
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
    "audio/x-mp3": "mp3",
    "audio/ogg": "ogg",
    "application/ogg": "ogg",
    "audio/opus": "ogg",
    "audio/mp4": "mp4",
    "audio/m4a": "mp4",
    "audio/x-m4a": "mp4",
    "video/mp4": "mp4",
    "audio/flac": "flac",
    "audio/x-flac": "flac",
}

ALLOWED_AUDIO_EXT_TO_FAMILY: dict[str, str] = {
    ".webm": "webm",
    ".wav": "wav",
    ".mp3": "mp3",
    ".mpeg": "mp3",
    ".mpga": "mp3",
    ".ogg": "ogg",
    ".oga": "ogg",
    ".opus": "ogg",
    ".m4a": "mp4",
    ".mp4": "mp4",
    ".flac": "flac",
}

AUDIO_FAMILY_CANONICAL: dict[str, tuple[str, str]] = {
    "webm": ("audio/webm", "webm"),
    "wav": ("audio/wav", "wav"),
    "mp3": ("audio/mpeg", "mp3"),
    "ogg": ("audio/ogg", "ogg"),
    "mp4": ("audio/mp4", "m4a"),
    "flac": ("audio/flac", "flac"),
}

_IMAGE_FTYP_BRANDS: frozenset[bytes] = frozenset(
    {b"heic", b"heix", b"hevc", b"hevx", b"mif1", b"msf1", b"avif", b"avis"}
)

_DISALLOWED_TEXT_PREFIXES: tuple[bytes, ...] = (
    b"<svg",
    b"<!doctype",
    b"<html",
    b"<?xml",
    b"<script",
    b"<head",
    b"<body",
)

_SECRET_PATTERN = re.compile(
    r"(sk_[0-9A-Za-z\-_]+|sk-[0-9A-Za-z\-_]+|xi-api-key\s*[:=]\s*\S+|"
    r"Bearer\s+\S+|AIza[0-9A-Za-z\-_]+|AQ\.[0-9A-Za-z\-_]+|tvly-[0-9A-Za-z\-_]+)",
    re.IGNORECASE,
)


def redact_voice_secrets(raw: str, api_key: str = "") -> str:
    """Redact API keys, Bearer tokens, and ElevenLabs secrets from error/log text."""
    text = raw or ""
    cleaned_key = (api_key or "").strip()
    if cleaned_key:
        text = text.replace(cleaned_key, "[REDACTED]")
    text = _SECRET_PATTERN.sub("[REDACTED]", text)
    return text.strip()[:240]


def _detect_audio_family(data: bytes) -> str | None:
    """Identify supported audio container/codec strictly from binary magic headers."""
    sample = data[:512].lstrip(b"\xef\xbb\xbf\x00 \t\r\n").lower()
    if sample.startswith(_DISALLOWED_TEXT_PREFIXES) or b"<svg" in sample or b"<html" in sample:
        return None

    if data.startswith(b"\x1a\x45\xdf\xa3"):
        return "webm"
    if len(data) >= 12 and data[:4] in {b"RIFF", b"RF64"} and data[8:12] == b"WAVE":
        return "wav"
    if data.startswith(b"OggS"):
        return "ogg"
    if data.startswith(b"fLaC"):
        return "flac"
    if data.startswith(b"ID3") or (
        len(data) >= 2
        and data[0] == 0xFF
        and (data[1] & 0xE0) == 0xE0
        and (data[1] & 0x18) != 0x08
        and (data[1] & 0x06) != 0x00
    ):
        return "mp3"
    if len(data) >= 12 and data[4:8] == b"ftyp" and data[8:12].lower() not in _IMAGE_FTYP_BRANDS:
        return "mp4"
    return None


def validate_audio_bytes(
    data: bytes,
    *,
    filename: str | None = None,
    declared_mime: str | None = None,
    max_mb: int = 10,
) -> tuple[str, str, str]:
    """Validate non-empty audio bytes, max size, MIME type, extension, and magic headers in memory."""
    if not data:
        raise AppError(
            status_code=400,
            code="invalid_audio_file",
            message="Audio file cannot be empty.",
        )

    effective_max_mb = max(1, max_mb)
    max_bytes = effective_max_mb * 1024 * 1024
    if len(data) > max_bytes:
        raise AppError(
            status_code=413,
            code="audio_too_large",
            message=f"Audio file exceeds the maximum allowed size of {effective_max_mb} MB.",
        )

    detected_family = _detect_audio_family(data)
    if not detected_family:
        raise AppError(
            status_code=400,
            code="invalid_audio_file",
            message="Unsupported or invalid audio file. Allowed formats: WebM, WAV, MP3, OGG, M4A/MP4, FLAC.",
        )

    if declared_mime:
        base_mime = declared_mime.split(";")[0].strip().lower()
        if base_mime and base_mime != "application/octet-stream":
            mime_family = ALLOWED_AUDIO_MIME_TO_FAMILY.get(base_mime)
            if mime_family != detected_family:
                raise AppError(
                    status_code=400,
                    code="invalid_audio_file",
                    message="Uploaded audio MIME type does not match a supported audio format.",
                )

    raw_name = Path(filename).name if filename else ""
    ext = Path(raw_name).suffix.lower() if raw_name else ""
    if ext:
        ext_family = ALLOWED_AUDIO_EXT_TO_FAMILY.get(ext)
        if ext_family != detected_family:
            raise AppError(
                status_code=400,
                code="invalid_audio_file",
                message="Uploaded audio file extension does not match the audio content.",
            )

    canonical_mime, canonical_ext = AUDIO_FAMILY_CANONICAL[detected_family]
    safe_stem = re.sub(r"[^A-Za-z0-9._-]", "_", Path(raw_name).stem).strip("._-") if raw_name else ""
    safe_filename = f"{safe_stem or 'voice-recording'}.{ext.lstrip('.') or canonical_ext}"
    return canonical_mime, canonical_ext, safe_filename


def prepare_text_for_speech(text: str) -> str:
    """Strip Markdown fences and emphasis punctuation cleanly while preserving all languages."""
    if not text:
        return ""

    cleaned = text.replace("\r\n", "\n").replace("\r", "\n")

    # Remove fenced code block delimiter lines (```lang / ~~~lang) without dropping text/prose.
    cleaned = re.sub(r"(?m)^[ \t]*(?:```+|~~~+)[A-Za-z0-9_+#.-]*[ \t]*$", "", cleaned)
    cleaned = re.sub(r"```+|~~~+", "", cleaned)

    # Replace Markdown images and links with their visible labels.
    cleaned = re.sub(r"!\[([^\]]*)\]\([^)\s]+(?:\s+\"[^\"]*\")?\)", r"\1", cleaned)
    cleaned = re.sub(r"\[([^\]]+)\]\([^)\s]+(?:\s+\"[^\"]*\")?\)", r"\1", cleaned)

    # Convert explicit HTML line breaks if present.
    cleaned = re.sub(r"<br\s*/?>", "\n", cleaned, flags=re.IGNORECASE)

    # Clean Markdown table separator rows and pipe columns.
    cleaned = re.sub(
        r"(?m)^[ \t]*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?[ \t]*$",
        "",
        cleaned,
    )
    cleaned = re.sub(r"(?m)^[ \t]*\|(.+?)\|[ \t]*$", r"\1", cleaned)
    cleaned = re.sub(r"[ \t]*\|[ \t]*", ", ", cleaned)

    # Remove headings, blockquotes, horizontal rules, and unordered bullet prefixes.
    cleaned = re.sub(r"(?m)^[ \t]{0,3}#{1,6}[ \t]+", "", cleaned)
    cleaned = re.sub(r"(?m)^[ \t]{0,3}(?:>[ \t]?)+", "", cleaned)
    cleaned = re.sub(r"(?m)^[ \t]*(?:[-*_][ \t]*){3,}$", "", cleaned)
    cleaned = re.sub(r"(?m)^[ \t]*[-*+][ \t]+", "", cleaned)

    # Strip inline backticks while keeping code tokens/identifiers readable.
    cleaned = re.sub(r"`+([^`\n]+?)`+", r"\1", cleaned)
    cleaned = cleaned.replace("`", "")

    # Strip paired Markdown emphasis/strikethrough without altering snake_case or Unicode marks.
    for _ in range(2):
        cleaned = re.sub(r"\*\*\*([^\n*]+?)\*\*\*", r"\1", cleaned)
        cleaned = re.sub(r"\*\*([^\n*]+?)\*\*", r"\1", cleaned)
        cleaned = re.sub(r"~~([^\n~]+?)~~", r"\1", cleaned)
        cleaned = re.sub(
            r"(?<!\S)___([^\n_]+?)___(?!\S)",
            r"\1",
            cleaned,
        )
        cleaned = re.sub(
            r"(?<!\S)__([^\n_]+?)__(?!\S)",
            r"\1",
            cleaned,
        )
        cleaned = re.sub(
            r"(?<!\*)\*(?!\s)([^\n*]+?)(?<!\s)\*(?!\*)",
            r"\1",
            cleaned,
        )
        cleaned = re.sub(
            r"(?:^|(?<=[\s(\"'«「]))_(?!\s)([^\n_]+?)(?<!\s)_(?=$|[\s.,!?;:)\"'»」。،؟])",
            r"\1",
            cleaned,
        )

    # Remove any leftover stray formatting markers.
    cleaned = re.sub(r"\*{2,}|~~+", "", cleaned)

    # Normalize spacing per line while preserving sentence boundaries.
    normalized_lines = [re.sub(r"[ \t]+", " ", line).strip() for line in cleaned.split("\n")]
    compact_lines = [line for line in normalized_lines if line]
    return "\n".join(compact_lines).strip()


def _default_elevenlabs_client_factory(
    api_key: str,
    timeout_seconds: float,
    http_client: httpx.AsyncClient | None = None,
) -> AsyncElevenLabs:
    if http_client is not None:
        return AsyncElevenLabs(api_key=api_key, timeout=timeout_seconds, httpx_client=http_client)
    return AsyncElevenLabs(api_key=api_key, timeout=timeout_seconds)


class ElevenLabsVoiceService:
    """Speech-to-Text (Scribe) and Text-to-Speech streaming via official ElevenLabs Async SDK."""

    def __init__(
        self,
        settings: Settings,
        client_factory: Callable[[str, float], Any] | None = None,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self.settings = settings
        self.client_factory = client_factory
        self.http_client = http_client

    def _build_client(self, api_key: str, timeout_seconds: float) -> tuple[Any, httpx.AsyncClient | None]:
        if self.client_factory is not None:
            return self.client_factory(api_key, timeout_seconds), None
        if self.http_client is not None:
            return _default_elevenlabs_client_factory(api_key, timeout_seconds, self.http_client), None
        owned_http = httpx.AsyncClient(timeout=timeout_seconds, follow_redirects=True)
        return _default_elevenlabs_client_factory(api_key, timeout_seconds, owned_http), owned_http

    def _require_api_key(self) -> str:
        api_key = self.settings.elevenlabs_api_key.get_secret_value().strip()
        if not api_key:
            raise AppError(
                status_code=500,
                code="voice_not_configured",
                message="ElevenLabs API key is not configured on the backend.",
            )
        return api_key

    def _extract_api_error_details(self, exc: ApiError, api_key: str) -> tuple[int, str, str]:
        status_code = int(getattr(exc, "status_code", 0) or 502)
        body = getattr(exc, "body", None)
        raw_status = ""
        raw_msg = ""

        if isinstance(body, dict):
            detail = body.get("detail")
            if isinstance(detail, dict):
                raw_status = str(detail.get("status") or "")
                raw_msg = str(detail.get("message") or detail.get("msg") or "")
            elif isinstance(detail, str):
                raw_msg = detail
            else:
                raw_status = str(body.get("status") or "")
                raw_msg = str(body.get("message") or body.get("error") or "")
        elif isinstance(body, str):
            raw_msg = body

        safe_status = redact_voice_secrets(raw_status, api_key)
        safe_msg = redact_voice_secrets(raw_msg, api_key)
        return status_code, safe_status, safe_msg

    def _map_api_error(self, exc: ApiError, api_key: str) -> AppError:
        status_code, safe_status, safe_msg = self._extract_api_error_details(exc, api_key)
        lower_text = f"{safe_status} {safe_msg}".lower()
        logger.warning(
            "ElevenLabs API error: status=%s api_status=%s detail=%s",
            status_code,
            safe_status or "unknown",
            safe_msg[:120],
        )

        if status_code == 402 or "payment_required" in lower_text:
            if "library" in lower_text or "free users cannot" in lower_text:
                return AppError(
                    status_code=402,
                    code="voice_quota_exhausted",
                    message="Selected ElevenLabs voice requires a paid plan or premade voice ID.",
                )
            return AppError(
                status_code=402,
                code="voice_quota_exhausted",
                message="ElevenLabs voice quota or plan credits are exhausted.",
            )

        if status_code == 401 or "invalid_api_key" in lower_text:
            if "missing_permissions" in lower_text:
                return AppError(
                    status_code=502,
                    code="voice_permission_denied",
                    message="ElevenLabs API key lacks permission for this voice operation.",
                )
            return AppError(
                status_code=502,
                code="voice_auth_error",
                message="ElevenLabs API authentication failed. Check ELEVENLABS_API_KEY in backend .env.",
            )

        if status_code == 429 or "too_many_requests" in lower_text or "rate_limit" in lower_text:
            if any(
                token in lower_text
                for token in ("quota", "credit", "character", "limit_exceeded", "detected_unusual_activity")
            ):
                return AppError(
                    status_code=429,
                    code="voice_quota_exhausted",
                    message="ElevenLabs voice quota exceeded. Please try again later or check your plan credits.",
                )
            return AppError(
                status_code=429,
                code="voice_rate_limited",
                message="ElevenLabs voice rate limit reached. Please wait a moment and try again.",
            )

        if status_code == 403:
            if any(token in lower_text for token in ("quota", "payment", "credit", "paid")):
                return AppError(
                    status_code=402,
                    code="voice_quota_exhausted",
                    message="ElevenLabs voice quota or plan credits are exhausted.",
                )
            return AppError(
                status_code=403,
                code="voice_permission_denied",
                message="ElevenLabs denied access for this voice request.",
            )

        if status_code in {400, 404, 422}:
            return AppError(
                status_code=400,
                code="voice_invalid_request",
                message=safe_msg or "Invalid voice request parameters.",
            )

        if status_code >= 500:
            return AppError(
                status_code=503,
                code="voice_service_unavailable",
                message="ElevenLabs voice service is temporarily unavailable. Please try again.",
            )

        return AppError(
            status_code=502,
            code="voice_provider_error",
            message="ElevenLabs voice request failed.",
        )

    def _map_exception(self, exc: Exception, api_key: str) -> AppError:
        if isinstance(exc, AppError):
            return exc
        if isinstance(exc, ApiError):
            return self._map_api_error(exc, api_key)
        if isinstance(exc, (asyncio.TimeoutError, TimeoutError, httpx.TimeoutException)):
            logger.warning("ElevenLabs voice request timed out: %s", type(exc).__name__)
            return AppError(
                status_code=504,
                code="voice_timeout",
                message="Voice processing timed out. Please try again.",
            )
        if isinstance(exc, (httpx.HTTPError, OSError, ConnectionError)):
            logger.warning("ElevenLabs network failure: %s", type(exc).__name__)
            return AppError(
                status_code=503,
                code="voice_network_error",
                message="Could not reach ElevenLabs voice service. Please check your connection and try again.",
            )
        logger.warning(
            "Unexpected voice processing failure: %s (%s)",
            type(exc).__name__,
            redact_voice_secrets(str(exc), api_key)[:120],
        )
        return AppError(
            status_code=502,
            code="voice_processing_failed",
            message="Voice processing failed unexpectedly.",
        )

    async def transcribe_audio(
        self,
        *,
        data: bytes,
        filename: str | None = None,
        declared_mime: str | None = None,
        language_code: str | None = None,
        model_id: str | None = None,
    ) -> VoiceTranscribeResponse:
        """Validate in-memory audio bytes and transcribe speech with ElevenLabs STT."""
        canonical_mime, _canonical_ext, safe_filename = validate_audio_bytes(
            data,
            filename=filename,
            declared_mime=declared_mime,
            max_mb=self.settings.voice_max_audio_mb,
        )
        api_key = self._require_api_key()
        resolved_model = (model_id or self.settings.elevenlabs_stt_model or "scribe_v2").strip()
        timeout_seconds = float(self.settings.voice_timeout_seconds)
        client, owned_http = self._build_client(api_key, timeout_seconds)

        kwargs: dict[str, Any] = {
            "model_id": resolved_model,
            "file": (safe_filename, data, canonical_mime),
        }
        if language_code and language_code.strip():
            kwargs["language_code"] = language_code.strip()

        try:
            response = await asyncio.wait_for(
                client.speech_to_text.convert(**kwargs),
                timeout=timeout_seconds,
            )
        except Exception as exc:
            raise self._map_exception(exc, api_key) from exc
        finally:
            if owned_http is not None:
                await owned_http.aclose()

        transcript_text = str(getattr(response, "text", "") or "").strip()
        resp_lang = getattr(response, "language_code", None)
        resp_prob = getattr(response, "language_probability", None)
        resp_dur = getattr(response, "audio_duration_secs", None)
        return VoiceTranscribeResponse(
            text=transcript_text,
            language_code=str(resp_lang) if isinstance(resp_lang, str) and resp_lang else None,
            language_probability=float(resp_prob) if isinstance(resp_prob, (int, float)) else None,
            audio_duration_secs=float(resp_dur) if isinstance(resp_dur, (int, float)) else None,
            model_id=resolved_model,
        )

    async def synthesize_stream(
        self,
        *,
        text: str,
        voice_id: str | None = None,
        model_id: str | None = None,
        language_code: str | None = None,
    ) -> AsyncIterator[bytes]:
        """Prepare clean speech text, eagerly fetch first MP3 chunk, and return streaming iterator."""
        spoken_text = prepare_text_for_speech(text)
        if not spoken_text:
            raise AppError(
                status_code=400,
                code="empty_speech_text",
                message="No speakable text found in the message.",
            )

        api_key = self._require_api_key()
        resolved_voice = (voice_id or self.settings.elevenlabs_voice_id or "EXAVITQu4vr4xnSDxMaL").strip()
        resolved_model = (model_id or self.settings.elevenlabs_tts_model or "eleven_multilingual_v2").strip()
        timeout_seconds = float(self.settings.voice_timeout_seconds)
        client, owned_http = self._build_client(api_key, timeout_seconds)

        kwargs: dict[str, Any] = {
            "text": spoken_text,
            "model_id": resolved_model,
            "output_format": DEFAULT_TTS_OUTPUT_FORMAT,
        }
        if language_code and language_code.strip():
            kwargs["language_code"] = language_code.strip()

        raw_stream: Any = None
        first_chunk: bytes | None = None
        try:
            raw_stream = client.text_to_speech.stream(resolved_voice, **kwargs)
            if inspect.isawaitable(raw_stream):
                raw_stream = await asyncio.wait_for(raw_stream, timeout=timeout_seconds)

            stream_iter = raw_stream.__aiter__()
            while True:
                chunk = await asyncio.wait_for(stream_iter.__anext__(), timeout=timeout_seconds)
                if chunk:
                    first_chunk = bytes(chunk)
                    break
        except StopAsyncIteration as exc:
            await self._close_stream_quietly(raw_stream)
            if owned_http is not None:
                await owned_http.aclose()
            raise AppError(
                status_code=502,
                code="voice_empty_audio",
                message="ElevenLabs returned empty audio output.",
            ) from exc
        except Exception as exc:
            await self._close_stream_quietly(raw_stream)
            if owned_http is not None:
                await owned_http.aclose()
            raise self._map_exception(exc, api_key) from exc

        async def _stream_audio_chunks() -> AsyncIterator[bytes]:
            try:
                assert first_chunk is not None
                yield first_chunk
                while True:
                    try:
                        chunk = await asyncio.wait_for(stream_iter.__anext__(), timeout=timeout_seconds)
                    except StopAsyncIteration:
                        break
                    if chunk:
                        yield bytes(chunk)
            except Exception as exc:
                logger.warning(
                    "Voice audio stream interrupted mid-transfer: %s",
                    type(exc).__name__,
                )
            finally:
                await self._close_stream_quietly(raw_stream)
                if owned_http is not None:
                    await owned_http.aclose()

        return _stream_audio_chunks()

    @staticmethod
    async def _close_stream_quietly(stream: Any) -> None:
        aclose = getattr(stream, "aclose", None)
        if callable(aclose):
            try:
                await aclose()
            except Exception:
                pass
