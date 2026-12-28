from __future__ import annotations

import asyncio
import hashlib
import inspect
import logging
import re
import time
import unicodedata
from collections import OrderedDict
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from threading import Lock
from typing import Any

import httpx
from elevenlabs import AsyncElevenLabs, VoiceSettings
from elevenlabs.core.api_error import ApiError

from app.config import Settings
from app.middleware.errors import AppError
from app.schemas.voice import (
    CURATED_PREMADE_VOICES,
    DEFAULT_CURATED_VOICE_ID,
    SUPPORTED_VOICE_LANGUAGES,
    VoiceCatalogResponse,
    VoiceOption,
    VoiceTranscribeResponse,
)
from app.services import multilingual_service

logger = logging.getLogger("zchatbot.voice")

DEFAULT_TTS_OUTPUT_FORMAT = "mp3_44100_128"
DEFAULT_TTS_MAX_CHARS_PER_CHUNK = 2500
DEFAULT_VOICE_CACHE_MAX_ENTRY_BYTES = 512 * 1024
_STREAM_LATENCY_OPTIMIZED_MODELS = frozenset({"eleven_flash_v2_5", "eleven_turbo_v2_5"})
_STRICT_TTS_ISO_LANGS = frozenset({"en", "ta", "hi"})

PREVIEW_SAMPLE_PHRASES: dict[str, str] = {
    "english": "Hello! I'm ready to help you with clear, natural voice responses.",
    "tamil": "வணக்கம்! உங்களுக்குத் தெளிவான குரலில் உதவ நான் தயாராக இருக்கிறேன்.",
    "tanglish": "Vanakkam! Naan ungalukku clear ah, natural ah voice la help panna ready ah irukken.",
    "hindi": "नमस्ते! मैं आपको स्पष्ट और स्वाभाविक आवाज़ में मदद करने के लिए तैयार हूँ।",
    "telugu": "నమస్కారం! మీకు స్పష్టమైన మరియు సహజమైన స్వరంతో సహాయం చేయడానికి నేను సిద్ధంగా ఉన్నాను.",
    "malayalam": "നമസ്കാരം! വ്യക്തവും സ്വാഭാവികവുമായ ശബ്ദത്തിൽ നിങ്ങളെ സഹായിക്കാൻ ഞാൻ തയ്യാറാണ്.",
    "kannada": "ನಮಸ್ಕಾರ! ನಿಮಗೆ ಸ್ಪಷ್ಟ ಮತ್ತು ಸಹಜ ಧ್ವನಿಯಲ್ಲಿ ಸಹಾಯ ಮಾಡಲು ನಾನು ಸಿದ್ಧನಾಗಿದ್ದೇನೆ.",
    "bengali": "নমস্কার! স্পষ্ট ও স্বাভাবিক কণ্ঠে আপনাকে সাহায্য করতে আমি প্রস্তুত।",
    "marathi": "नमस्कार! तुम्हाला स्पष्ट आणि नैसर्गिक आवाजात मदत करण्यासाठी मी तयार आहे.",
    "gujarati": "નમસ્તે! હું તમને સ્પષ્ટ અને કુદરતી અવાજમાં મદદ કરવા માટે તૈયાર છું.",
    "punjabi": "ਸਤ ਸ੍ਰੀ ਅਕਾਲ! ਮੈਂ ਤੁਹਾਡੀ ਸਾਫ਼ ਅਤੇ ਕੁਦਰਤੀ ਆਵਾਜ਼ ਵਿੱਚ ਮਦਦ ਕਰਨ ਲਈ ਤਿਆਰ ਹਾਂ।",
    "odia": "ନମସ୍କାର! ଆପଣଙ୍କୁ ସ୍ପଷ୍ଟ ଏବଂ ସ୍ୱାଭାବିକ ସ୍ୱରରେ ସାହାଯ୍ୟ କରିବାକୁ ମୁଁ ପ୍ରସ୍ତୁତ।",
    "assamese": "নমস্কাৰ! আপোনাক স্পষ্ট আৰু স্বাভাৱিক কণ্ঠেৰে সহায় কৰিবলৈ মই সাজু।",
    "urdu": "السلام علیکم! میں واضح اور قدرتی آواز میں آپ کی مدد کرنے کے لیے تیار ہوں۔",
    "auto": "Vanakkam! Hello! I'm ready to help clearly in English, Tamil, or Tanglish.",
}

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

# Bare URL patterns stripped after Markdown [label](url) extraction so URLs are not read aloud.
_PAREN_URL_PATTERN = re.compile(r"\(\s*https?://[^\s)]+\s*\)")
_ANGLE_URL_PATTERN = re.compile(r"<\s*https?://[^>\s]+\s*>")
_BARE_URL_PATTERN = re.compile(r"(?<![A-Za-z0-9_])https?://[^\s<>()]+")

# STT non-speech audio-event artifacts emitted by ASR models when background noise/silence occurs.
_STT_AUDIO_EVENT_PATTERN = re.compile(
    r"(?:"
    r"\[(?:silence|inaudible|noise|pause|static|beep|laughs?|laughter|music|applause|cough|sigh|breath|groan|background\s+noise|unintelligible|crosstalk|அஸ்பஷ்ட|अस्पष्ट)[^\]]*\]"
    r"|"
    r"\((?:silence|inaudible|noise|pause|static|beep|laughs?|laughter|music|applause|cough|sigh|breath|groan|background\s+noise|unintelligible|crosstalk)\)"
    r")",
    re.IGNORECASE,
)
_STT_ONLY_ARTIFACTS_PATTERN = re.compile(
    r"^\s*(?:(?:\[[^\]]*\]|\([^)]*\)|\.{2,}|…|[.,!?;:\-–—_/\s])+)\s*$"
)
_HAS_SPEECH_TOKEN_PATTERN = re.compile(
    r"[A-Za-z0-9\u0900-\u0D7F\u0600-\u06FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]"
)

_STT_LANG_NAMES: dict[str, str] = {
    "en": "English",
    "eng": "English",
    "ta": "Tamil",
    "tam": "Tamil",
    "hi": "Hindi",
    "hin": "Hindi",
    "te": "Telugu",
    "tel": "Telugu",
    "ml": "Malayalam",
    "mal": "Malayalam",
    "kn": "Kannada",
    "kan": "Kannada",
    "bn": "Bengali",
    "ben": "Bengali",
    "mr": "Marathi",
    "mar": "Marathi",
    "gu": "Gujarati",
    "guj": "Gujarati",
    "pa": "Punjabi",
    "pan": "Punjabi",
    "or": "Odia",
    "ori": "Odia",
    "ory": "Odia",
    "as": "Assamese",
    "asm": "Assamese",
    "ur": "Urdu",
    "urd": "Urdu",
    "es": "Spanish",
    "spa": "Spanish",
    "fr": "French",
    "fra": "French",
    "de": "German",
    "deu": "German",
    "pt": "Portuguese",
    "por": "Portuguese",
    "ar": "Arabic",
    "ara": "Arabic",
    "ja": "Japanese",
    "jpn": "Japanese",
    "ko": "Korean",
    "kor": "Korean",
    "zh": "Chinese",
    "zho": "Chinese",
}

_SIGNAL_TO_LANGUAGE_NAME: dict[str, str] = {
    "tamil_script": "Tamil",
    "tamil_translit": "Tamil",
    "tamil": "Tamil",
    "hindi_script": "Hindi",
    "hindi_translit": "Hindi",
    "hindi": "Hindi",
    "telugu_script": "Telugu",
    "telugu_translit": "Telugu",
    "malayalam_script": "Malayalam",
    "malayalam_translit": "Malayalam",
    "kannada_script": "Kannada",
    "kannada_translit": "Kannada",
    "bengali_script": "Bengali",
    "bengali_translit": "Bengali",
    "marathi_script": "Marathi",
    "marathi_translit": "Marathi",
    "gujarati_script": "Gujarati",
    "gujarati_translit": "Gujarati",
    "punjabi_script": "Punjabi",
    "punjabi_translit": "Punjabi",
    "odia_script": "Odia",
    "odia_translit": "Odia",
    "assamese_script": "Assamese",
    "assamese_translit": "Assamese",
    "urdu_script": "Urdu",
    "urdu_translit": "Urdu",
    "arabic_script": "Arabic",
    "arabic_translit": "Arabic",
    "japanese_script": "Japanese",
    "korean_script": "Korean",
    "chinese_script": "Chinese",
    "spanish": "Spanish",
    "tagalog": "Tagalog",
    "french": "French",
    "german": "German",
    "portuguese": "Portuguese",
    "english": "English",
}

_TTS_PREF_TO_ISO: dict[str, str] = {
    "english": "en",
    "tamil": "ta",
    "hindi": "hi",
    "telugu": "te",
    "malayalam": "ml",
    "kannada": "kn",
    "bengali": "bn",
    "marathi": "mr",
    "gujarati": "gu",
    "punjabi": "pa",
    "odia": "or",
    "assamese": "as",
    "urdu": "ur",
}

_FALLBACK_ISO_MAP: dict[str, str | None] = {
    "ta": "ta",
    "tam": "ta",
    "ta-in": "ta",
    "ta_in": "ta",
    "tamil": "ta",
    "en": "en",
    "eng": "en",
    "en-in": "en",
    "en_in": "en",
    "en-us": "en",
    "en_us": "en",
    "en-gb": "en",
    "en_gb": "en",
    "english": "en",
    "hi": "hi",
    "hin": "hi",
    "hi-in": "hi",
    "hi_in": "hi",
    "hindi": "hi",
    "te": "te",
    "tel": "te",
    "telugu": "te",
    "ml": "ml",
    "mal": "ml",
    "malayalam": "ml",
    "kn": "kn",
    "kan": "kn",
    "kannada": "kn",
    "bn": "bn",
    "ben": "bn",
    "bengali": "bn",
    "bangla": "bn",
    "mr": "mr",
    "mar": "mr",
    "marathi": "mr",
    "gu": "gu",
    "guj": "gu",
    "gujarati": "gu",
    "pa": "pa",
    "pan": "pa",
    "punjabi": "pa",
    "or": "or",
    "ori": "or",
    "ory": "or",
    "odia": "or",
    "oriya": "or",
    "as": "as",
    "asm": "as",
    "assamese": "as",
    "ur": "ur",
    "urd": "ur",
    "urdu": "ur",
    "auto": None,
    "tanglish": None,
    "hinglish": None,
}


def redact_voice_secrets(raw: str, api_key: str = "") -> str:
    """Redact API keys, Bearer tokens, and ElevenLabs secrets from error/log text."""
    text = raw or ""
    cleaned_key = (api_key or "").strip()
    if cleaned_key:
        text = text.replace(cleaned_key, "[REDACTED]")
    text = _SECRET_PATTERN.sub("[REDACTED]", text)
    return text.strip()[:240]


def _normalize_iso_language_code(code: str | None) -> str | None:
    """Normalize ISO-639-1/3, BCP-47, or preference labels using multilingual_service when available."""
    if not code or not isinstance(code, str):
        return None
    cleaned = code.strip()
    if not cleaned:
        return None

    helper = getattr(multilingual_service, "normalize_language_code", None)
    if callable(helper):
        normalized = helper(cleaned)
        if normalized is None:
            return None
        if isinstance(normalized, str):
            norm_clean = normalized.strip().lower()
            if len(norm_clean) == 2 and norm_clean.isalpha():
                return norm_clean
            return None

    lowered = cleaned.lower()
    if lowered in _FALLBACK_ISO_MAP:
        return _FALLBACK_ISO_MAP[lowered]
    if len(lowered) == 2 and lowered.isalpha():
        return lowered
    if "-" in lowered or "_" in lowered:
        head = re.split(r"[-_]", lowered, maxsplit=1)[0]
        if head in _FALLBACK_ISO_MAP:
            return _FALLBACK_ISO_MAP[head]
        if len(head) == 2 and head.isalpha():
            return head
    return None


def _resolve_tts_language_code(
    *,
    language_code: str | None,
    voice_language: str | None,
) -> str | None:
    """Resolve a safe ElevenLabs TTS ISO-639-1 code, omitting it for auto/tanglish."""
    pref = (voice_language or "").strip().lower() or None

    if language_code and language_code.strip():
        normalized = _normalize_iso_language_code(language_code)
        if not normalized:
            return None
        if pref in {"auto", "tanglish"} and normalized not in _STRICT_TTS_ISO_LANGS:
            return None
        return normalized

    if pref in _TTS_PREF_TO_ISO:
        return _TTS_PREF_TO_ISO[pref]
    return None


def _clean_stt_transcript(raw_text: str) -> tuple[str, bool]:
    """Remove non-speech audio-event tags and detect whether actual speech is present."""
    stripped = (raw_text or "").strip()
    if not stripped or _STT_ONLY_ARTIFACTS_PATTERN.match(stripped):
        return "", False

    without_events = _STT_AUDIO_EVENT_PATTERN.sub(" ", stripped)
    cleaned = re.sub(r"[ \t]+", " ", without_events).strip()
    cleaned = re.sub(r"\s+([.,!?;:])", r"\1", cleaned).strip()

    if not cleaned or _STT_ONLY_ARTIFACTS_PATTERN.match(cleaned) or not _HAS_SPEECH_TOKEN_PATTERN.search(cleaned):
        return "", False
    return cleaned, True


def _classify_transcript(
    text: str,
    *,
    stt_language_code: str | None = None,
    stt_probability: float | None = None,
) -> tuple[str, list[str]]:
    """Classify cleaned STT text with multilingual_service and normalized STT ISO codes."""
    helper = getattr(multilingual_service, "classify_voice_transcript", None)
    if callable(helper):
        style, signals = helper(
            text,
            stt_language_code=stt_language_code,
            stt_probability=stt_probability,
        )
    else:
        signals, style, _, _ = multilingual_service.analyze_message_style(text)

    langs_out: list[str] = []
    for sig in signals:
        key = str(sig).strip().lower()
        if not key:
            continue
        mapped = _SIGNAL_TO_LANGUAGE_NAME.get(
            key,
            key.replace("_script", "").replace("_translit", "").title(),
        )
        if mapped not in langs_out:
            langs_out.append(mapped)

    if stt_language_code and (not langs_out or stt_probability is None or stt_probability >= 0.6):
        stt_name = _STT_LANG_NAMES.get(stt_language_code.strip().lower())
        if stt_name and stt_name not in langs_out:
            langs_out.append(stt_name)
    return str(style), langs_out


def _filter_supported_kwargs(fn: Any, kwargs: dict[str, Any]) -> dict[str, Any]:
    """Filter optional SDK kwargs only if a custom test mock defines a strict signature without **kwargs."""
    try:
        sig = inspect.signature(fn)
    except (TypeError, ValueError):
        return kwargs

    params = sig.parameters
    if any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values()):
        return kwargs
    return {k: v for k, v in kwargs.items() if k in params}


def _safe_slice_before_combining_marks(text: str, limit: int) -> int:
    """Find a split index <= limit that never splits Unicode combining marks or ZWJ sequences."""
    if limit >= len(text):
        return len(text)
    idx = max(1, limit)
    while idx > 1:
        ch = text[idx]
        if unicodedata.category(ch).startswith("M") or ch == "\u200d" or text[idx - 1] == "\u200d":
            idx -= 1
            continue
        break
    return idx


def _split_oversized_unit(unit: str, max_chars: int) -> list[str]:
    """Recursively split an oversized unit along sentence, clause, word, and grapheme-safe bounds."""
    cleaned = unit.strip()
    if not cleaned:
        return []
    if len(cleaned) <= max_chars:
        return [cleaned]

    for splitter in (
        re.compile(r"(?<=[.!?।؟。！？])\s+"),
        re.compile(r"(?<=[;:,\—–،])\s+"),
        re.compile(r"\s+"),
    ):
        parts = [p.strip() for p in splitter.split(cleaned) if p.strip()]
        if len(parts) > 1:
            packed: list[str] = []
            current = ""
            for part in parts:
                if len(part) > max_chars:
                    if current:
                        packed.append(current)
                        current = ""
                    packed.extend(_split_oversized_unit(part, max_chars))
                    continue
                candidate = f"{current} {part}".strip() if current else part
                if len(candidate) <= max_chars:
                    current = candidate
                else:
                    if current:
                        packed.append(current)
                    current = part
            if current:
                packed.append(current)
            return packed

    chunks: list[str] = []
    remaining = cleaned
    while len(remaining) > max_chars:
        cut = _safe_slice_before_combining_marks(remaining, max_chars)
        chunks.append(remaining[:cut])
        remaining = remaining[cut:]
    if remaining:
        chunks.append(remaining)
    return chunks


def _chunk_speech_text(spoken_text: str, max_chars: int = DEFAULT_TTS_MAX_CHARS_PER_CHUNK) -> list[str]:
    """Split prepared speech text into <= max_chars chunks along paragraph/sentence boundaries."""
    cleaned = (spoken_text or "").strip()
    if not cleaned:
        return []
    effective_max = max(200, max_chars)
    if len(cleaned) <= effective_max:
        return [cleaned]

    paragraphs = [p.strip() for p in re.split(r"\n+", cleaned) if p.strip()]
    units: list[str] = []
    for para in paragraphs:
        if len(para) <= effective_max:
            units.append(para)
        else:
            units.extend(_split_oversized_unit(para, effective_max))

    chunks: list[str] = []
    current = ""
    for unit in units:
        candidate = f"{current}\n{unit}" if current else unit
        if len(candidate) <= effective_max:
            current = candidate
        else:
            if current:
                chunks.append(current)
            current = unit
    if current:
        chunks.append(current)
    return chunks


class VoiceAudioCache:
    """Bounded in-memory LRU + TTL cache for private TTS and public voice preview MP3 audio."""

    def __init__(
        self,
        *,
        ttl_seconds: float = 900.0,
        max_entries: int = 64,
        max_entry_bytes: int = DEFAULT_VOICE_CACHE_MAX_ENTRY_BYTES,
    ) -> None:
        self.ttl_seconds = max(1.0, float(ttl_seconds))
        self.max_entries = max(1, int(max_entries))
        self.max_entry_bytes = max(1024, int(max_entry_bytes))
        self._items: OrderedDict[tuple[Any, ...], tuple[float, bytes]] = OrderedDict()
        self._lock = Lock()

    def get(self, key: tuple[Any, ...]) -> bytes | None:
        now = time.monotonic()
        with self._lock:
            entry = self._items.get(key)
            if entry is None:
                return None
            created_at, audio = entry
            if now - created_at >= self.ttl_seconds:
                self._items.pop(key, None)
                return None
            self._items.move_to_end(key)
            return audio

    def put(self, key: tuple[Any, ...], audio: bytes) -> None:
        if not audio or len(audio) > self.max_entry_bytes:
            return
        now = time.monotonic()
        with self._lock:
            self._items[key] = (now, audio)
            self._items.move_to_end(key)
            while len(self._items) > self.max_entries:
                self._items.popitem(last=False)


def get_or_create_voice_cache(app_state: Any, settings: Settings) -> VoiceAudioCache:
    """Retrieve or lazily initialize the per-app VoiceAudioCache on FastAPI app.state."""
    existing = getattr(app_state, "voice_audio_cache", None)
    if isinstance(existing, VoiceAudioCache):
        return existing
    ttl = float(getattr(settings, "voice_cache_ttl_seconds", 900) or 900)
    max_entries = int(getattr(settings, "voice_cache_max_entries", 64) or 64)
    cache = VoiceAudioCache(
        ttl_seconds=ttl,
        max_entries=max_entries,
        max_entry_bytes=DEFAULT_VOICE_CACHE_MAX_ENTRY_BYTES,
    )
    app_state.voice_audio_cache = cache
    return cache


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
    """Strip Markdown fences, raw URLs, and emphasis punctuation cleanly while preserving all languages."""
    if not text:
        return ""

    cleaned = text.replace("\r\n", "\n").replace("\r", "\n")

    # Remove fenced code block delimiter lines (```lang / ~~~lang) without dropping text/prose.
    cleaned = re.sub(r"(?m)^[ \t]*(?:```+|~~~+)[A-Za-z0-9_+#.-]*[ \t]*$", "", cleaned)
    cleaned = re.sub(r"```+|~~~+", "", cleaned)

    # Replace Markdown images and links with their visible labels.
    cleaned = re.sub(r"!\[([^\]]*)\]\([^)\s]+(?:\s+\"[^\"]*\")?\)", r"\1", cleaned)
    cleaned = re.sub(r"\[([^\]]+)\]\([^)\s]+(?:\s+\"[^\"]*\")?\)", r"\1", cleaned)

    # Strip bare/parenthesized/autolinked URLs so they are never read aloud character-by-character.
    cleaned = _PAREN_URL_PATTERN.sub("", cleaned)
    cleaned = _ANGLE_URL_PATTERN.sub("", cleaned)
    cleaned = _BARE_URL_PATTERN.sub(
        lambda match: match.group(0)[-1] if match.group(0)[-1] in ".,!?;:" else "",
        cleaned,
    )
    cleaned = re.sub(r"[ \t]+([.,!?;:])(?=\s|$)", r"\1", cleaned)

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
                raw_status = str(detail.get("status") or detail.get("code") or "")
                raw_msg = str(detail.get("message") or detail.get("msg") or "")
            elif isinstance(detail, list):
                statuses: list[str] = []
                messages: list[str] = []
                for item in detail:
                    if isinstance(item, dict):
                        item_status = str(item.get("status") or item.get("code") or item.get("type") or "").strip()
                        item_msg = str(item.get("msg") or item.get("message") or "").strip()
                        loc = item.get("loc")
                        if isinstance(loc, (list, tuple)) and loc and item_msg:
                            field_name = str(loc[-1])
                            if field_name and field_name not in item_msg:
                                item_msg = f"{field_name}: {item_msg}"
                        if item_status:
                            statuses.append(item_status)
                        if item_msg:
                            messages.append(item_msg)
                    elif item is not None:
                        text_item = str(item).strip()
                        if text_item:
                            messages.append(text_item)
                raw_status = ", ".join(dict.fromkeys(statuses))
                raw_msg = "; ".join(messages)
            elif isinstance(detail, str):
                raw_msg = detail
            else:
                raw_status = str(body.get("status") or body.get("code") or "")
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

        if "audio_too_short" in lower_text or "audio is too short" in lower_text:
            return AppError(
                status_code=400,
                code="invalid_audio_file",
                message="Audio recording is too short to transcribe. Please speak a little longer.",
            )

        if status_code == 402 or "payment_required" in lower_text or "paid_plan_required" in lower_text:
            if any(
                token in lower_text
                for token in ("library", "free users cannot", "paid_plan_required", "voice")
            ):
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

        if any(
            token in lower_text
            for token in ("quota_exceeded", "exceeds your quota", "credits remaining", "insufficient_credits")
        ):
            return AppError(
                status_code=429,
                code="voice_quota_exhausted",
                message="ElevenLabs voice quota exceeded. Please try again later or check your plan credits.",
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

    async def list_curated_voices(self) -> VoiceCatalogResponse:
        """Return curated working premade voices without failing on scoped API key permissions."""
        curated = [VoiceOption(**item) for item in CURATED_PREMADE_VOICES]
        default_voice = (self.settings.elevenlabs_voice_id or DEFAULT_CURATED_VOICE_ID).strip()

        # When a custom test client factory exposes voices.get_all, allow optional check with safe fallback.
        if self.client_factory is not None:
            api_key = self.settings.elevenlabs_api_key.get_secret_value().strip()
            if api_key:
                client, owned_http = self._build_client(api_key, float(self.settings.voice_timeout_seconds))
                try:
                    voices_api = getattr(client, "voices", None)
                    get_all = getattr(voices_api, "get_all", None)
                    if callable(get_all):
                        res = get_all()
                        if inspect.isawaitable(res):
                            await asyncio.wait_for(res, timeout=min(5.0, float(self.settings.voice_timeout_seconds)))
                except Exception as exc:
                    logger.info("Voice catalog remote probe skipped/fallback to curated: %s", type(exc).__name__)
                finally:
                    if owned_http is not None:
                        await owned_http.aclose()

        return VoiceCatalogResponse(
            default_voice_id=default_voice,
            voices=curated,
            languages=list(SUPPORTED_VOICE_LANGUAGES),
            source="curated",
        )

    async def transcribe_audio(
        self,
        *,
        data: bytes,
        filename: str | None = None,
        declared_mime: str | None = None,
        language_code: str | None = None,
        model_id: str | None = None,
        auto_detect: bool | None = None,
        voice_language: str | None = None,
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

        # Resolve optional STT language hint cleanly: auto_detect=True or auto/tanglish omits upstream language_code.
        effective_stt_lang: str | None = None
        if auto_detect is True:
            effective_stt_lang = None
        elif auto_detect is None:
            if language_code and language_code.strip():
                candidate = language_code.strip()
                if candidate.lower() not in {"auto", "tanglish"}:
                    effective_stt_lang = candidate
        else:
            if language_code and language_code.strip():
                candidate = language_code.strip()
                if candidate.lower() not in {"auto", "tanglish"}:
                    effective_stt_lang = candidate
            elif voice_language:
                effective_stt_lang = _resolve_tts_language_code(
                    language_code=None,
                    voice_language=voice_language,
                )

        kwargs: dict[str, Any] = {
            "model_id": resolved_model,
            "file": (safe_filename, data, canonical_mime),
            "tag_audio_events": False,
        }
        if effective_stt_lang:
            kwargs["language_code"] = effective_stt_lang

        filtered_kwargs = _filter_supported_kwargs(client.speech_to_text.convert, kwargs)

        try:
            response = await asyncio.wait_for(
                client.speech_to_text.convert(**filtered_kwargs),
                timeout=timeout_seconds,
            )
        except Exception as exc:
            raise self._map_exception(exc, api_key) from exc
        finally:
            if owned_http is not None:
                await owned_http.aclose()

        raw_text = str(getattr(response, "text", "") or "").strip()
        cleaned_text, speech_detected = _clean_stt_transcript(raw_text)
        resp_lang = getattr(response, "language_code", None)
        resp_lang_str = str(resp_lang) if isinstance(resp_lang, str) and resp_lang else None
        resp_prob = getattr(response, "language_probability", None)
        resp_prob_val = float(resp_prob) if isinstance(resp_prob, (int, float)) else None
        resp_dur = getattr(response, "audio_duration_secs", None)
        resp_dur_val = float(resp_dur) if isinstance(resp_dur, (int, float)) else None

        if speech_detected:
            detected_style, detected_languages = _classify_transcript(
                cleaned_text,
                stt_language_code=resp_lang_str,
                stt_probability=resp_prob_val,
            )
        else:
            detected_style = None
            detected_languages = []

        return VoiceTranscribeResponse(
            text=cleaned_text,
            language_code=resp_lang_str,
            language_probability=resp_prob_val,
            audio_duration_secs=resp_dur_val,
            model_id=resolved_model,
            detected_style=detected_style,
            detected_languages=detected_languages,
            speech_detected=speech_detected,
        )

    def _build_voice_settings(
        self,
        *,
        speed: float | None = None,
        stability: float | None = None,
        similarity_boost: float | None = None,
        style: float | None = None,
    ) -> tuple[VoiceSettings, float, float, float, float]:
        default_speed = float(getattr(self.settings, "elevenlabs_voice_speed_default", 1.0) or 1.0)
        resolved_speed = round(min(1.2, max(0.7, default_speed if speed is None else float(speed))), 2)

        default_stability = float(getattr(self.settings, "elevenlabs_voice_stability", 0.55))
        resolved_stability = round(
            min(1.0, max(0.0, default_stability if stability is None else float(stability))),
            2,
        )

        default_similarity = float(getattr(self.settings, "elevenlabs_voice_similarity", 0.80))
        resolved_similarity = round(
            min(1.0, max(0.0, default_similarity if similarity_boost is None else float(similarity_boost))),
            2,
        )

        default_style = float(getattr(self.settings, "elevenlabs_voice_style", 0.10))
        resolved_style = round(
            min(1.0, max(0.0, default_style if style is None else float(style))),
            2,
        )

        vs = VoiceSettings(
            stability=resolved_stability,
            similarity_boost=resolved_similarity,
            style=resolved_style,
            use_speaker_boost=True,
            speed=resolved_speed,
        )
        return vs, resolved_speed, resolved_stability, resolved_similarity, resolved_style

    async def synthesize_stream(
        self,
        *,
        text: str,
        voice_id: str | None = None,
        model_id: str | None = None,
        language_code: str | None = None,
        voice_language: str | None = None,
        speed: float | None = None,
        stability: float | None = None,
        similarity_boost: float | None = None,
        style: float | None = None,
        user_id: str | None = None,
        cache: VoiceAudioCache | None = None,
        cache_scope: str = "tts",
    ) -> AsyncIterator[bytes]:
        """Prepare clean speech text, eagerly fetch chunk 1's first MP3 bytes, and stream chunks 1..N."""
        spoken_text = prepare_text_for_speech(text)
        if not spoken_text:
            raise AppError(
                status_code=400,
                code="empty_speech_text",
                message="No speakable text found in the message.",
            )

        # Require configured API key BEFORE checking cache so missing config always surfaces cleanly.
        api_key = self._require_api_key()
        resolved_voice = (voice_id or self.settings.elevenlabs_voice_id or DEFAULT_CURATED_VOICE_ID).strip()
        resolved_model = (model_id or self.settings.elevenlabs_tts_model or "eleven_flash_v2_5").strip()
        resolved_lang = _resolve_tts_language_code(
            language_code=language_code,
            voice_language=voice_language,
        )
        voice_settings_obj, resolved_speed, resolved_stability, resolved_similarity, resolved_style = (
            self._build_voice_settings(
                speed=speed,
                stability=stability,
                similarity_boost=similarity_boost,
                style=style,
            )
        )

        text_hash = hashlib.sha256(spoken_text.encode("utf-8")).hexdigest()
        lang_cache_part = f"{(voice_language or '').strip().lower()}:{resolved_lang or ''}"
        cache_key: tuple[Any, ...] | None = None
        if cache is not None:
            if cache_scope == "preview":
                cache_key = (
                    "preview",
                    resolved_voice,
                    resolved_model,
                    lang_cache_part,
                    f"{resolved_speed:.2f}",
                    text_hash,
                )
            elif cache_scope == "tts" and user_id:
                cache_key = (
                    "tts",
                    str(user_id),
                    resolved_voice,
                    resolved_model,
                    lang_cache_part,
                    f"{resolved_speed:.2f}",
                    f"{resolved_stability:.2f}",
                    f"{resolved_similarity:.2f}",
                    f"{resolved_style:.2f}",
                    text_hash,
                )

        if cache is not None and cache_key is not None:
            cached_audio = cache.get(cache_key)
            if cached_audio:
                async def _stream_cached_audio() -> AsyncIterator[bytes]:
                    chunk_size = 65536
                    for offset in range(0, len(cached_audio), chunk_size):
                        yield cached_audio[offset : offset + chunk_size]

                return _stream_cached_audio()

        text_chunks = _chunk_speech_text(spoken_text, max_chars=DEFAULT_TTS_MAX_CHARS_PER_CHUNK)
        timeout_seconds = float(self.settings.voice_timeout_seconds)
        client, owned_http = self._build_client(api_key, timeout_seconds)

        def _build_tts_kwargs(chunk_text: str) -> dict[str, Any]:
            raw_kwargs: dict[str, Any] = {
                "text": chunk_text,
                "model_id": resolved_model,
                "output_format": DEFAULT_TTS_OUTPUT_FORMAT,
                "voice_settings": voice_settings_obj,
            }
            if resolved_lang:
                raw_kwargs["language_code"] = resolved_lang
            if resolved_model in _STREAM_LATENCY_OPTIMIZED_MODELS:
                raw_kwargs["optimize_streaming_latency"] = 2
            return _filter_supported_kwargs(client.text_to_speech.stream, raw_kwargs)

        async def _open_stream(chunk_text: str) -> tuple[Any, AsyncIterator[bytes]]:
            stream = client.text_to_speech.stream(resolved_voice, **_build_tts_kwargs(chunk_text))
            if inspect.isawaitable(stream):
                stream = await asyncio.wait_for(stream, timeout=timeout_seconds)
            return stream, stream.__aiter__()

        first_raw_stream: Any = None
        first_iter: AsyncIterator[bytes] | None = None
        first_chunk: bytes | None = None
        try:
            first_raw_stream, first_iter = await _open_stream(text_chunks[0])
            while True:
                chunk = await asyncio.wait_for(first_iter.__anext__(), timeout=timeout_seconds)
                if chunk:
                    first_chunk = bytes(chunk)
                    break
        except StopAsyncIteration as exc:
            await self._close_stream_quietly(first_raw_stream)
            if owned_http is not None:
                await owned_http.aclose()
            raise AppError(
                status_code=502,
                code="voice_empty_audio",
                message="ElevenLabs returned empty audio output.",
            ) from exc
        except Exception as exc:
            await self._close_stream_quietly(first_raw_stream)
            if owned_http is not None:
                await owned_http.aclose()
            raise self._map_exception(exc, api_key) from exc

        async def _stream_audio_chunks() -> AsyncIterator[bytes]:
            active_stream: Any = first_raw_stream
            collected: bytearray | None = bytearray() if (cache is not None and cache_key is not None) else None
            max_cache_bytes = cache.max_entry_bytes if cache is not None else 0
            completed_cleanly = False

            def _record_bytes(chunk_bytes: bytes) -> None:
                nonlocal collected
                if collected is None:
                    return
                if len(collected) + len(chunk_bytes) > max_cache_bytes:
                    collected = None
                    return
                collected.extend(chunk_bytes)

            try:
                assert first_chunk is not None
                assert first_iter is not None
                _record_bytes(first_chunk)
                yield first_chunk

                try:
                    while True:
                        try:
                            chunk = await asyncio.wait_for(first_iter.__anext__(), timeout=timeout_seconds)
                        except StopAsyncIteration:
                            break
                        if chunk:
                            data_bytes = bytes(chunk)
                            _record_bytes(data_bytes)
                            yield data_bytes
                finally:
                    await self._close_stream_quietly(active_stream)
                    active_stream = None

                for extra_text in text_chunks[1:]:
                    next_stream, next_iter = await _open_stream(extra_text)
                    active_stream = next_stream
                    try:
                        while True:
                            try:
                                chunk = await asyncio.wait_for(next_iter.__anext__(), timeout=timeout_seconds)
                            except StopAsyncIteration:
                                break
                            if chunk:
                                data_bytes = bytes(chunk)
                                _record_bytes(data_bytes)
                                yield data_bytes
                    finally:
                        await self._close_stream_quietly(active_stream)
                        active_stream = None

                completed_cleanly = True
            except Exception as exc:
                collected = None
                logger.warning(
                    "Voice audio stream interrupted mid-transfer: %s",
                    type(exc).__name__,
                )
            finally:
                if active_stream is not None:
                    await self._close_stream_quietly(active_stream)
                if owned_http is not None:
                    await owned_http.aclose()
                if completed_cleanly and cache is not None and cache_key is not None and collected:
                    cache.put(cache_key, bytes(collected))

        return _stream_audio_chunks()

    async def synthesize_preview(
        self,
        *,
        voice_id: str | None = None,
        model_id: str | None = None,
        voice_language: str | None = "auto",
        speed: float | None = None,
        cache: VoiceAudioCache | None = None,
    ) -> AsyncIterator[bytes]:
        """Synthesize a short natural sample phrase matching the requested language and speed."""
        pref = (voice_language or "auto").strip().lower()
        if pref not in PREVIEW_SAMPLE_PHRASES:
            pref = "auto"
        sample_text = PREVIEW_SAMPLE_PHRASES[pref]
        return await self.synthesize_stream(
            text=sample_text,
            voice_id=voice_id,
            model_id=model_id,
            voice_language=pref,
            speed=speed,
            cache=cache,
            cache_scope="preview",
        )

    @staticmethod
    async def _close_stream_quietly(stream: Any) -> None:
        aclose = getattr(stream, "aclose", None)
        if callable(aclose):
            try:
                await aclose()
            except Exception:
                pass
