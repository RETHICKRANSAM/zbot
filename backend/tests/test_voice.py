from __future__ import annotations

import asyncio
import json
import logging
import tempfile
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from elevenlabs.core.api_error import ApiError

from app.services.voice_service import prepare_text_for_speech, redact_voice_secrets
from tests.conftest import USER_A_ID, USER_B_ID, make_jwt

# Minimal valid binary headers for all supported audio containers
VALID_WEBM_BYTES = b"\x1a\x45\xdf\xa3\x9f\x42\x86\x81\x01\x42\xf7\x81\x01\x42\xf2\x81\x04" + b"\x00" * 64
VALID_WAV_BYTES = b"RIFF\x24\x00\x00\x00WAVEfmt " + b"\x00" * 48
VALID_MP3_ID3_BYTES = b"ID3\x04\x00\x00\x00\x00\x00\x10" + b"\xff\xfb\x90\x00" + b"\x00" * 48
VALID_MP3_FRAME_BYTES = b"\xff\xfb\x90\x00" + b"\x00" * 64
VALID_OGG_BYTES = b"OggS\x00\x02" + b"\x00" * 64
VALID_M4A_BYTES = b"\x00\x00\x00\x18ftypM4A \x00\x00\x00\x00M4A " + b"\x00" * 48
VALID_FLAC_BYTES = b"fLaC\x00\x00\x00\x22" + b"\x00" * 64

TEST_ELEVENLABS_KEY = "sk_test_elevenlabs_secret_987654321"


class FakeElevenLabsClient:
    """Fake AsyncElevenLabs client mirroring SDK async signatures for deterministic testing."""

    def __init__(
        self,
        *,
        stt_handler: Any | None = None,
        tts_handler: Any | None = None,
    ) -> None:
        self.stt_calls: list[dict[str, Any]] = []
        self.tts_calls: list[tuple[str, dict[str, Any]]] = []
        self.stream_closed = False

        async def _convert(**kwargs: Any) -> Any:
            self.stt_calls.append(kwargs)
            if stt_handler is None:
                return SimpleNamespace(
                    text="Hello from Z Chatbot voice mode.",
                    language_code="eng",
                    language_probability=0.98,
                    audio_duration_secs=1.25,
                )
            result = stt_handler(kwargs)
            if asyncio.iscoroutine(result):
                return await result
            return result

        async def _stream(voice_id: str, **kwargs: Any):
            self.tts_calls.append((voice_id, kwargs))
            if tts_handler is None:
                chunks: list[bytes] = [b"ID3\x04\x00\x00\x00\x00\x00\x00", b"\xff\xfb\x90\x00" + b"\xaa" * 32]
            else:
                result = tts_handler(voice_id, kwargs)
                if isinstance(result, Exception):
                    raise result
                if hasattr(result, "__aiter__"):
                    try:
                        async for item in result:
                            yield item
                    finally:
                        self.stream_closed = True
                    return
                chunks = list(result)
            try:
                for chunk in chunks:
                    yield chunk
            finally:
                self.stream_closed = True

        self.speech_to_text = SimpleNamespace(convert=_convert)
        self.text_to_speech = SimpleNamespace(stream=_stream)


class CapturingGeminiClient:
    """Captures exact Gemini system_instruction & contents for voice-to-chat integration tests."""

    def __init__(self, reply_by_turn: list[str]) -> None:
        self.calls: list[dict[str, Any]] = []
        self._replies = list(reply_by_turn)

        async def _generate_content_stream(**kwargs: Any):
            self.calls.append(kwargs)
            reply = self._replies[len(self.calls) - 1] if len(self.calls) <= len(self._replies) else "OK"

            async def _gen():
                yield SimpleNamespace(
                    candidates=[
                        SimpleNamespace(
                            finish_reason="STOP",
                            content=SimpleNamespace(parts=[SimpleNamespace(thought=False, text=reply)]),
                        )
                    ]
                )

            return _gen()

        self.aio = SimpleNamespace(models=SimpleNamespace(generate_content_stream=_generate_content_stream))


def _parse_sse_events(raw_text: str) -> list[tuple[str, dict[str, Any]]]:
    events: list[tuple[str, dict[str, Any]]] = []
    for block in raw_text.strip().split("\n\n"):
        if not block.strip():
            continue
        event_name = "message"
        data_line = ""
        for line in block.splitlines():
            if line.startswith("event:"):
                event_name = line[6:].strip()
            elif line.startswith("data:"):
                data_line = line[5:].strip()
        if data_line:
            events.append((event_name, json.loads(data_line)))
    return events


def _make_voice_app(make_test_app, *, fake_elevenlabs: FakeElevenLabsClient | None = None, **overrides: Any):
    defaults: dict[str, Any] = {
        "feature_voice": True,
        "elevenlabs_api_key": TEST_ELEVENLABS_KEY,
        "elevenlabs_stt_model": "scribe_v2",
        "elevenlabs_tts_model": "eleven_multilingual_v2",
        "elevenlabs_voice_id": "EXAVITQu4vr4xnSDxMaL",
        "voice_max_audio_mb": 10,
        "voice_timeout_seconds": 30.0,
    }
    defaults.update(overrides)
    app, client = make_test_app(**defaults)
    if fake_elevenlabs is not None:
        app.state.voice_client_factory = lambda _key, _timeout: fake_elevenlabs
    return app, client


@pytest.mark.asyncio
async def test_voice_auth_feature_flag_and_public_config_secret_isolation(make_test_app) -> None:
    """Voice routes require JWT auth (401), enforce feature_voice (403), and never expose ELEVENLABS_API_KEY."""
    fake = FakeElevenLabsClient()
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    # 1. feature_voice=False by default -> 403 feature_disabled (while unauthenticated gets 401 first)
    app_off, client_off = _make_voice_app(make_test_app, fake_elevenlabs=fake, feature_voice=False)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app_off), base_url="http://test") as api:
        unauth_stt = await api.post(
            "/api/voice/transcribe",
            files={"file": ("clip.webm", VALID_WEBM_BYTES, "audio/webm")},
        )
        assert unauth_stt.status_code == 401
        assert unauth_stt.json()["error"]["code"] == "unauthorized"

        unauth_tts = await api.post("/api/voice/synthesize", json={"text": "Hello"})
        assert unauth_tts.status_code == 401
        assert unauth_tts.json()["error"]["code"] == "unauthorized"

        bad_jwt = await api.post(
            "/api/voice/synthesize",
            json={"text": "Hello"},
            headers={"Authorization": "Bearer not-a-valid-jwt"},
        )
        assert bad_jwt.status_code == 401
        assert bad_jwt.json()["error"]["code"] == "invalid_token"

        disabled_stt = await api.post(
            "/api/voice/transcribe",
            files={"file": ("clip.webm", VALID_WEBM_BYTES, "audio/webm")},
            headers=headers,
        )
        assert disabled_stt.status_code == 403
        assert disabled_stt.json()["error"]["code"] == "feature_disabled"

        disabled_tts = await api.post(
            "/api/voice/synthesize",
            json={"text": "Hello"},
            headers=headers,
        )
        assert disabled_tts.status_code == 403
        assert disabled_tts.json()["error"]["code"] == "feature_disabled"

        cfg_off = await api.get("/api/config")
        assert cfg_off.status_code == 200
        assert cfg_off.json()["features"]["voice"] is False
        assert TEST_ELEVENLABS_KEY not in cfg_off.text
        assert "elevenlabs_api_key" not in cfg_off.text
    await client_off.aclose()

    # 2. feature_voice=True -> /api/config exposes flag only, never API key
    app_on, client_on = _make_voice_app(make_test_app, fake_elevenlabs=fake, feature_voice=True)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app_on), base_url="http://test") as api:
        cfg_on = await api.get("/api/config")
        assert cfg_on.status_code == 200
        assert cfg_on.json()["features"]["voice"] is True
        assert TEST_ELEVENLABS_KEY not in cfg_on.text
        assert "elevenlabs_api_key" not in cfg_on.text
    await client_on.aclose()


@pytest.mark.asyncio
async def test_voice_error_redaction_and_missing_key_handling(make_test_app, caplog) -> None:
    """Secrets in upstream errors/logs are redacted and missing API key returns 500 voice_not_configured."""
    redacted = redact_voice_secrets(
        f"Auth error with {TEST_ELEVENLABS_KEY} and xi-api-key: sk_inline_999 and Bearer secret-jwt-token",
        TEST_ELEVENLABS_KEY,
    )
    assert TEST_ELEVENLABS_KEY not in redacted
    assert "sk_inline_999" not in redacted
    assert "secret-jwt-token" not in redacted
    assert "[REDACTED]" in redacted

    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    # Missing API key
    app_no_key, client_no_key = _make_voice_app(make_test_app, fake_elevenlabs=FakeElevenLabsClient(), elevenlabs_api_key="")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app_no_key), base_url="http://test") as api:
        r_stt = await api.post(
            "/api/voice/transcribe",
            files={"file": ("clip.webm", VALID_WEBM_BYTES, "audio/webm")},
            headers=headers,
        )
        assert r_stt.status_code == 500
        assert r_stt.json()["error"]["code"] == "voice_not_configured"

        r_tts = await api.post("/api/voice/synthesize", json={"text": "Hello"}, headers=headers)
        assert r_tts.status_code == 500
        assert r_tts.json()["error"]["code"] == "voice_not_configured"
    await client_no_key.aclose()

    # Upstream exception containing raw secret never leaks in response or logs
    def leaking_stt(_kwargs: dict[str, Any]):
        raise RuntimeError(f"Unexpected upstream trace xi-api-key={TEST_ELEVENLABS_KEY} sk_another_secret")

    def leaking_tts(_voice_id: str, _kwargs: dict[str, Any]):
        raise ApiError(
            status_code=400,
            body={"detail": {"status": "bad_request", "message": f"Invalid token {TEST_ELEVENLABS_KEY}"}},
        )

    fake_leak = FakeElevenLabsClient(stt_handler=leaking_stt, tts_handler=leaking_tts)
    app_leak, client_leak = _make_voice_app(make_test_app, fake_elevenlabs=fake_leak)

    with caplog.at_level(logging.WARNING, logger="zchatbot.voice"):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app_leak), base_url="http://test") as api:
            stt_res = await api.post(
                "/api/voice/transcribe",
                files={"file": ("clip.webm", VALID_WEBM_BYTES, "audio/webm")},
                headers=headers,
            )
            assert stt_res.status_code == 502
            assert stt_res.json()["error"]["code"] == "voice_processing_failed"
            assert TEST_ELEVENLABS_KEY not in stt_res.text
            assert "sk_another_secret" not in stt_res.text

            tts_res = await api.post("/api/voice/synthesize", json={"text": "Hello"}, headers=headers)
            assert tts_res.status_code == 400
            assert tts_res.json()["error"]["code"] == "voice_invalid_request"
            assert TEST_ELEVENLABS_KEY not in tts_res.text
            assert "[REDACTED]" in tts_res.text

    assert TEST_ELEVENLABS_KEY not in caplog.text
    assert "sk_another_secret" not in caplog.text
    await client_leak.aclose()


@pytest.mark.asyncio
async def test_voice_audio_validation_rejects_invalid_and_oversized_payloads(make_test_app) -> None:
    """Empty, <svg>, HTML, plain text, mismatched MIME/ext return 400 invalid_audio_file; >max MB returns 413."""
    fake = FakeElevenLabsClient()
    app, client = _make_voice_app(make_test_app, fake_elevenlabs=fake, voice_max_audio_mb=1)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    invalid_samples = [
        ("empty.webm", b"", "audio/webm"),
        ("xss.svg", b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>", "image/svg+xml"),
        ("disguised_svg.webm", b"  \n<svg onload=alert(1)>", "audio/webm"),
        ("page.html", b"<!DOCTYPE html><html><body>Not audio</body></html>", "text/html"),
        ("disguised_html.wav", b"<html><head></head><body>fake wav</body></html>", "audio/wav"),
        ("notes.txt", b"Just plain text pretending to be voice audio.", "text/plain"),
        ("disguised_text.mp3", b"Plain text inside mp3 filename", "audio/mpeg"),
        ("wrong_ext.mp3", VALID_WAV_BYTES, "audio/wav"),
        ("wrong_mime.webm", VALID_WEBM_BYTES, "text/plain"),
    ]

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        for fname, payload, mime in invalid_samples:
            res = await api.post(
                "/api/voice/transcribe",
                files={"file": (fname, payload, mime)},
                headers=headers,
            )
            assert res.status_code == 400, f"Expected 400 for {fname}, got {res.status_code}"
            assert res.json()["error"]["code"] == "invalid_audio_file"

        # 1 MB limit + 1 byte -> 413 audio_too_large
        oversized = VALID_WEBM_BYTES + b"\x00" * (1024 * 1024 + 1 - len(VALID_WEBM_BYTES))
        res_large = await api.post(
            "/api/voice/transcribe",
            files={"file": ("too_big.webm", oversized, "audio/webm")},
            headers=headers,
        )
        assert res_large.status_code == 413
        assert res_large.json()["error"]["code"] == "audio_too_large"
        assert fake.stt_calls == []

    await client.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("filename", "raw_bytes", "upload_mime", "expected_canonical_mime"),
    [
        ("recording.webm", VALID_WEBM_BYTES, "audio/webm", "audio/webm"),
        ("recording.wav", VALID_WAV_BYTES, "audio/wav", "audio/wav"),
        ("recording.mp3", VALID_MP3_ID3_BYTES, "audio/mpeg", "audio/mpeg"),
        ("recording_frame.mp3", VALID_MP3_FRAME_BYTES, "audio/mp3", "audio/mpeg"),
        ("recording.ogg", VALID_OGG_BYTES, "audio/ogg", "audio/ogg"),
        ("recording.m4a", VALID_M4A_BYTES, "audio/mp4", "audio/mp4"),
        ("recording.flac", VALID_FLAC_BYTES, "audio/flac", "audio/flac"),
    ],
)
async def test_voice_accepts_all_audio_formats_in_memory_without_temp_files(
    make_test_app,
    filename: str,
    raw_bytes: bytes,
    upload_mime: str,
    expected_canonical_mime: str,
) -> None:
    """All 6 supported audio formats are validated and forwarded strictly in memory with zero temp files."""
    fake = FakeElevenLabsClient()
    app, client = _make_voice_app(make_test_app, fake_elevenlabs=fake)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    backend_root = Path(__file__).resolve().parents[1]
    skip_dirs = {"__pycache__", ".pytest_cache"}
    workspace_before = {
        p for p in backend_root.rglob("*") if not any(part in skip_dirs for part in p.parts)
    }
    temp_dir = Path(tempfile.gettempdir())
    temp_before = set(temp_dir.iterdir())

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        res = await api.post(
            "/api/voice/transcribe",
            files={"file": (filename, raw_bytes, upload_mime)},
            headers=headers,
        )
        assert res.status_code == 200
        body = res.json()
        assert body["text"] == "Hello from Z Chatbot voice mode."
        assert body["model_id"] == "scribe_v2"

    assert len(fake.stt_calls) == 1
    sent_name, sent_bytes, sent_mime = fake.stt_calls[0]["file"]
    assert sent_name.endswith(Path(filename).suffix)
    assert isinstance(sent_bytes, bytes)
    assert sent_bytes == raw_bytes
    assert sent_mime == expected_canonical_mime

    workspace_after = {
        p for p in backend_root.rglob("*") if not any(part in skip_dirs for part in p.parts)
    }
    assert workspace_after == workspace_before
    new_temp_audio = [
        p
        for p in (set(temp_dir.iterdir()) - temp_before)
        if p.suffix.lower() in {".webm", ".wav", ".mp3", ".ogg", ".m4a", ".flac"} or "voice" in p.name.lower()
    ]
    assert new_temp_audio == []

    await client.aclose()


@pytest.mark.asyncio
async def test_voice_transcribe_multilingual_validation_and_rate_limit(make_test_app) -> None:
    """STT transcribes English, Pure Tamil, Tanglish, and Hindi+English and validates optional fields/rate limits."""
    samples = [
        ("eng", "Hello, welcome to Z Chatbot voice mode."),
        ("tam", "வணக்கம், நீங்கள் எப்படி இருக்கிறீர்கள்?"),
        ("tam", "Vanakkam! Inniku Python machine learning easy ah explain pannu."),
        ("tam", "எனக்கு Python decorators easy ah explain pannu."),
        ("hin", "Namaste! Ye Python API error fix kaise karna hai?"),
    ]
    idx = 0

    def stt_handler(_kwargs: dict[str, Any]):
        nonlocal idx
        lang, transcript = samples[idx]
        idx += 1
        return SimpleNamespace(
            text=transcript,
            language_code=lang,
            language_probability=0.97,
            audio_duration_secs=2.4,
        )

    fake = FakeElevenLabsClient(stt_handler=stt_handler)
    app, client = _make_voice_app(make_test_app, fake_elevenlabs=fake, rate_limit_upload_per_minute=10)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        for i, (expected_lang, expected_text) in enumerate(samples):
            form_data = {"language_code": expected_lang, "model_id": "scribe_v2"} if i == 1 else {}
            res = await api.post(
                "/api/voice/transcribe",
                data=form_data,
                files={"file": (f"turn_{i}.webm", VALID_WEBM_BYTES, "audio/webm")},
                headers=headers,
            )
            assert res.status_code == 200
            data = res.json()
            assert data["text"] == expected_text
            assert data["language_code"] == expected_lang
            assert data["language_probability"] == pytest.approx(0.97)
            assert data["audio_duration_secs"] == pytest.approx(2.4)
            assert data["model_id"] == "scribe_v2"

        # Verify optional language_code was forwarded only when supplied
        assert fake.stt_calls[1]["language_code"] == "tam"
        assert "language_code" not in fake.stt_calls[0]

        # Invalid language_code / model_id rejected cleanly
        bad_lang = await api.post(
            "/api/voice/transcribe",
            data={"language_code": "tamil!!"},
            files={"file": ("bad.webm", VALID_WEBM_BYTES, "audio/webm")},
            headers=headers,
        )
        assert bad_lang.status_code == 400
        assert bad_lang.json()["error"]["code"] == "validation_error"

        bad_model = await api.post(
            "/api/voice/transcribe",
            data={"model_id": "scribe_v2;drop"},
            files={"file": ("bad.webm", VALID_WEBM_BYTES, "audio/webm")},
            headers=headers,
        )
        assert bad_model.status_code == 400
        assert bad_model.json()["error"]["code"] == "validation_error"

    await client.aclose()


@pytest.mark.asyncio
async def test_voice_transcribe_upstream_errors(make_test_app) -> None:
    """/api/voice/transcribe maps upstream 429/401/504/503 failures cleanly without leaking keys."""
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    stt_errors: list[tuple[Exception, int, str]] = [
        (
            ApiError(status_code=429, body={"detail": {"status": "quota_exceeded", "message": "Quota exceeded"}}),
            429,
            "voice_quota_exhausted",
        ),
        (
            ApiError(status_code=401, body={"detail": {"status": "invalid_api_key", "message": TEST_ELEVENLABS_KEY}}),
            502,
            "voice_auth_error",
        ),
        (httpx.ReadTimeout("STT timed out"), 504, "voice_timeout"),
        (httpx.ConnectError("Network down"), 503, "voice_network_error"),
    ]
    for exc, expected_status, expected_code in stt_errors:
        fake_err = FakeElevenLabsClient(stt_handler=lambda _kw, e=exc: (_ for _ in ()).throw(e))
        app_err, client_err = _make_voice_app(make_test_app, fake_elevenlabs=fake_err, rate_limit_upload_per_minute=20)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app_err), base_url="http://test") as api:
            err_res = await api.post(
                "/api/voice/transcribe",
                files={"file": ("clip.webm", VALID_WEBM_BYTES, "audio/webm")},
                headers=headers,
            )
            assert err_res.status_code == expected_status
            assert err_res.json()["error"]["code"] == expected_code
            assert TEST_ELEVENLABS_KEY not in err_res.text
        await client_err.aclose()


@pytest.mark.asyncio
async def test_voice_transcribe_enforces_upload_rate_limit(make_test_app) -> None:
    """/api/voice/transcribe enforces upload rate limits with HTTP 429."""
    rl_headers = {"Authorization": f"Bearer {make_jwt(USER_B_ID)}"}
    app_rl, client_rl = _make_voice_app(make_test_app, fake_elevenlabs=FakeElevenLabsClient(), rate_limit_upload_per_minute=2)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app_rl), base_url="http://test") as api:
        for _ in range(2):
            ok = await api.post(
                "/api/voice/transcribe",
                files={"file": ("clip.webm", VALID_WEBM_BYTES, "audio/webm")},
                headers=rl_headers,
            )
            assert ok.status_code == 200
        blocked = await api.post(
            "/api/voice/transcribe",
            files={"file": ("clip.webm", VALID_WEBM_BYTES, "audio/webm")},
            headers=rl_headers,
        )
        assert blocked.status_code == 429
        assert blocked.json()["error"]["code"] == "rate_limit_exceeded"
    await client_rl.aclose()


@pytest.mark.asyncio
async def test_voice_transcribe_routes_into_gemini_chat_stream_preserving_multilingual_history(make_test_app) -> None:
    """Transcribed Tamil -> Tanglish -> Hindi+English -> English route into Gemini chat preserving full history."""
    stt_turns = [
        ("tam", "வணக்கம், எனக்கு Python decorators பற்றி விளக்குங்கள்."),
        ("tam", "Idha oru real world example oda easy ah explain pannu."),
        ("hin", "Namaste! Ab isko Hinglish mein short summary batao."),
        ("eng", "Now summarize that cleanly in English."),
    ]
    stt_idx = 0

    def stt_handler(_kwargs: dict[str, Any]):
        nonlocal stt_idx
        lang, text = stt_turns[stt_idx]
        stt_idx += 1
        return SimpleNamespace(text=text, language_code=lang, language_probability=0.96, audio_duration_secs=2.1)

    fake_voice = FakeElevenLabsClient(stt_handler=stt_handler)
    fake_gemini = CapturingGeminiClient(
        [
            "வணக்கம்! Python decorator என்பது ஒரு function-இன் செயல்பாட்டை மாற்றாமல் கூடுதல் திறன் சேர்க்கும் wrapper ஆகும்.",
            "Super! Timing measure panna `@timer` decorator use panni original function touch pannama runtime check pannalam.",
            "Haan! Python mein decorator ek function ko wrap karke bina code badle extra logging ya timing add karta hai.",
            "In short, Python decorators wrap functions to add reusable behavior cleanly.",
        ]
    )

    app, client = _make_voice_app(
        make_test_app,
        fake_elevenlabs=fake_voice,
        llm_provider="gemini",
        llm_base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        llm_default_model="gemini-3.5-flash-lite",
        llm_available_models="gemini-3.5-flash-lite,gemini-3.5-flash",
        llm_api_key="AQ.test-gemini-voice-key",
        feature_web_search=False,
    )
    app.state.genai_client_factory = lambda _k, _t: fake_gemini
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        conv_id: str | None = None
        for turn_idx in range(len(stt_turns)):
            stt_res = await api.post(
                "/api/voice/transcribe",
                files={"file": (f"voice_{turn_idx}.webm", VALID_WEBM_BYTES, "audio/webm")},
                headers=headers,
            )
            assert stt_res.status_code == 200
            transcribed_text = stt_res.json()["text"]

            chat_payload: dict[str, Any] = {"content": transcribed_text}
            if conv_id is not None:
                chat_payload["conversation_id"] = conv_id

            chat_res = await api.post("/api/chat/stream", json=chat_payload, headers=headers)
            assert chat_res.status_code == 200
            events = _parse_sse_events(chat_res.text)
            if conv_id is None:
                meta = next(data for name, data in events if name == "meta")
                conv_id = meta["conversation"]["id"]
            done = next(data for name, data in events if name == "done")
            assert done["status"] == "completed"

        # Check exact prompts & switch guidance sent to Gemini across all 4 turns
        assert len(fake_gemini.calls) == 4
        assert fake_gemini.calls[0]["contents"][-1].parts[0].text == stt_turns[0][1]
        assert "tamil_script" in fake_gemini.calls[0]["config"].system_instruction

        turn2_texts = [c.parts[0].text for c in fake_gemini.calls[1]["contents"]]
        assert turn2_texts == [
            stt_turns[0][1],
            "வணக்கம்! Python decorator என்பது ஒரு function-இன் செயல்பாட்டை மாற்றாமல் கூடுதல் திறன் சேர்க்கும் wrapper ஆகும்.",
            stt_turns[1][1],
        ]
        assert "switched style" in fake_gemini.calls[1]["config"].system_instruction
        assert "tanglish" in fake_gemini.calls[1]["config"].system_instruction.lower()

        turn3_texts = [c.parts[0].text for c in fake_gemini.calls[2]["contents"]]
        assert len(turn3_texts) == 5
        assert turn3_texts[-1] == stt_turns[2][1]
        assert "switched style" in fake_gemini.calls[2]["config"].system_instruction
        assert "hinglish" in fake_gemini.calls[2]["config"].system_instruction.lower()

        turn4_texts = [c.parts[0].text for c in fake_gemini.calls[3]["contents"]]
        assert len(turn4_texts) == 7
        assert turn4_texts[-1] == stt_turns[3][1]

        detail = await api.get(f"/api/conversations/{conv_id}", headers=headers)
        assert detail.status_code == 200
        stored_msgs = detail.json()["messages"]
        assert len(stored_msgs) == 8
        assert [m["content"] for m in stored_msgs if m["role"] == "user"] == [t[1] for t in stt_turns]

    await client.aclose()


def test_prepare_text_for_speech_strips_markdown_while_preserving_multilingual_and_code_tokens() -> None:
    """prepare_text_for_speech removes Markdown syntax cleanly without losing Tamil, Hindi, Tanglish, or snake_case."""
    raw = (
        "### Python `my_helper_fn` Guide\n\n"
        "> **வணக்கம்!** Use [Z Docs](https://example.com) and ![diagram](https://example.com/pic.png).\n"
        "- **Enakku** *easy ah* _explain_ ~~old~~ `async_worker` pannu.\n"
        "- नमस्ते *दोस्त* and مرحبا **بك**\n\n"
        "| Lang | Feature |\n"
        "| :--- | ---: |\n"
        "| Python | ML |\n\n"
        "---\n"
        "```python\n"
        "def my_helper_fn(user_id):\n"
        "    return user_id\n"
        "```"
    )
    cleaned = prepare_text_for_speech(raw)

    assert "```" not in cleaned
    assert "###" not in cleaned
    assert "**" not in cleaned
    assert "~~" not in cleaned
    assert "`" not in cleaned
    assert "https://example.com" not in cleaned
    assert "| :---" not in cleaned
    assert "---" not in cleaned

    assert "Python my_helper_fn Guide" in cleaned
    assert "வணக்கம்!" in cleaned
    assert "Z Docs" in cleaned
    assert "diagram" in cleaned
    assert "Enakku easy ah explain old async_worker pannu." in cleaned
    assert "नमस्ते दोस्त" in cleaned
    assert "مرحبا بك" in cleaned
    assert "Lang, Feature" in cleaned
    assert "Python, ML" in cleaned
    assert "def my_helper_fn(user_id):" in cleaned

    assert prepare_text_for_speech("***\n```\n```") == ""


@pytest.mark.asyncio
async def test_voice_synthesize_streams_mp3_and_preserves_stored_markdown_messages(make_test_app) -> None:
    """POST /api/voice/synthesize streams MP3 chunks cleanly and never mutates stored Markdown chat messages."""
    markdown_reply = (
        "### வணக்கம்!\n\n"
        "**Python** `my_wrapper_fn` example:\n"
        "```python\n"
        "def my_wrapper_fn(fn):\n"
        "    return fn\n"
        "```"
    )
    fake_gemini = CapturingGeminiClient([markdown_reply])
    mp3_chunk_1 = b"ID3\x04\x00\x00\x00\x00\x00\x10" + b"\x11" * 24
    mp3_chunk_2 = b"\xff\xfb\x90\x00" + b"\x22" * 40
    fake_voice = FakeElevenLabsClient(tts_handler=lambda _v, _kw: [mp3_chunk_1, b"", mp3_chunk_2])

    app, client = _make_voice_app(
        make_test_app,
        fake_elevenlabs=fake_voice,
        llm_provider="gemini",
        llm_base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        llm_default_model="gemini-3.5-flash-lite",
        llm_api_key="AQ.test-gemini-key",
        feature_web_search=False,
    )
    app.state.genai_client_factory = lambda _k, _t: fake_gemini
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        chat_res = await api.post(
            "/api/chat/stream",
            json={"content": "Explain Python decorators in Tamil"},
            headers=headers,
        )
        assert chat_res.status_code == 200
        conv_id = next(d for n, d in _parse_sse_events(chat_res.text) if n == "meta")["conversation"]["id"]

        before_detail = await api.get(f"/api/conversations/{conv_id}", headers=headers)
        stored_assistant = before_detail.json()["messages"][1]["content"]
        assert stored_assistant == markdown_reply

        tts_res = await api.post(
            "/api/voice/synthesize",
            json={
                "text": stored_assistant,
                "voice_id": "EXAVITQu4vr4xnSDxMaL",
                "model_id": "eleven_multilingual_v2",
                "language_code": "ta",
            },
            headers=headers,
        )
        assert tts_res.status_code == 200
        assert tts_res.headers["content-type"].startswith("audio/mpeg")
        assert tts_res.headers["cache-control"] == "no-store"
        assert tts_res.headers["x-content-type-options"] == "nosniff"
        assert tts_res.content == mp3_chunk_1 + mp3_chunk_2
        assert tts_res.content.startswith(b"ID3")

        assert len(fake_voice.tts_calls) == 1
        called_voice, called_kwargs = fake_voice.tts_calls[0]
        assert called_voice == "EXAVITQu4vr4xnSDxMaL"
        assert called_kwargs["model_id"] == "eleven_multilingual_v2"
        assert called_kwargs["output_format"] == "mp3_44100_128"
        assert called_kwargs["language_code"] == "ta"
        assert called_kwargs["text"] == prepare_text_for_speech(markdown_reply)
        assert "**" not in called_kwargs["text"]
        assert "```" not in called_kwargs["text"]
        assert fake_voice.stream_closed is True

        # Stored message in DB remains completely unmutated
        after_detail = await api.get(f"/api/conversations/{conv_id}", headers=headers)
        assert after_detail.json()["messages"][1]["content"] == markdown_reply

        # Input validation edge cases
        blank_res = await api.post("/api/voice/synthesize", json={"text": "   "}, headers=headers)
        assert blank_res.status_code == 422

        bad_voice_id = await api.post(
            "/api/voice/synthesize",
            json={"text": "Hello", "voice_id": "voice;bad"},
            headers=headers,
        )
        assert bad_voice_id.status_code == 422

        markdown_only_res = await api.post(
            "/api/voice/synthesize",
            json={"text": "***\n```\n```"},
            headers=headers,
        )
        assert markdown_only_res.status_code == 400
        assert markdown_only_res.json()["error"]["code"] == "empty_speech_text"

    await client.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("raise_inside_stream", [False, True])
@pytest.mark.parametrize(
    ("exc_factory", "expected_status", "expected_code", "expected_snippet"),
    [
        (
            lambda: ApiError(
                status_code=429,
                body={"detail": {"status": "quota_exceeded", "message": "Character quota exceeded"}},
            ),
            429,
            "voice_quota_exhausted",
            "quota exceeded",
        ),
        (
            lambda: ApiError(
                status_code=429,
                body={"detail": {"status": "too_many_requests", "message": "Rate limit exceeded"}},
            ),
            429,
            "voice_rate_limited",
            "rate limit",
        ),
        (
            lambda: ApiError(
                status_code=402,
                body={"detail": {"status": "payment_required", "message": "Free users cannot use library voices via the API"}},
            ),
            402,
            "voice_quota_exhausted",
            "premade voice",
        ),
        (
            lambda: ApiError(
                status_code=401,
                body={"detail": {"status": "invalid_api_key", "message": f"Invalid key {TEST_ELEVENLABS_KEY}"}},
            ),
            502,
            "voice_auth_error",
            "authentication failed",
        ),
        (
            lambda: ApiError(
                status_code=401,
                body={"detail": {"status": "missing_permissions", "message": "Missing voices_read permission"}},
            ),
            502,
            "voice_permission_denied",
            "lacks permission",
        ),
        (
            lambda: httpx.ReadTimeout("ElevenLabs TTS timed out"),
            504,
            "voice_timeout",
            "timed out",
        ),
        (
            lambda: httpx.ConnectError("Could not reach ElevenLabs"),
            503,
            "voice_network_error",
            "Could not reach ElevenLabs",
        ),
    ],
)
async def test_voice_synthesize_upstream_failures_return_json_before_streaming_headers(
    make_test_app,
    raise_inside_stream: bool,
    exc_factory,
    expected_status: int,
    expected_code: str,
    expected_snippet: str,
) -> None:
    """Upstream 429/402/401/504/503 errors abort eagerly before sending audio/mpeg 200 streaming headers."""

    def tts_handler(_voice_id: str, _kwargs: dict[str, Any]):
        err = exc_factory()
        if not raise_inside_stream:
            raise err

        async def _failing_gen():
            if False:
                yield b""
            raise err

        return _failing_gen()

    fake = FakeElevenLabsClient(tts_handler=tts_handler)
    app, client = _make_voice_app(make_test_app, fake_elevenlabs=fake)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        res = await api.post("/api/voice/synthesize", json={"text": "Vanakkam!"}, headers=headers)
        assert res.status_code == expected_status
        assert res.headers["content-type"].startswith("application/json")
        body = res.json()
        assert body["error"]["code"] == expected_code
        assert expected_snippet.lower() in body["error"]["message"].lower()
        assert TEST_ELEVENLABS_KEY not in res.text

    await client.aclose()


@pytest.mark.asyncio
async def test_voice_synthesize_empty_stream_and_chat_rate_limit(make_test_app) -> None:
    """Empty upstream TTS stream returns 502 voice_empty_audio; /synthesize enforces chat rate limit."""
    fake_empty = FakeElevenLabsClient(tts_handler=lambda _v, _kw: [])
    app, client = _make_voice_app(make_test_app, fake_elevenlabs=fake_empty, rate_limit_chat_per_minute=2)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        empty_res = await api.post("/api/voice/synthesize", json={"text": "Hello"}, headers=headers)
        assert empty_res.status_code == 502
        assert empty_res.json()["error"]["code"] == "voice_empty_audio"

        # 2nd request counts against rate limit (1st was empty_res), 3rd hits 429 rate_limit_exceeded
        fake_ok = FakeElevenLabsClient()
        app.state.voice_client_factory = lambda _k, _t: fake_ok

        ok_res = await api.post("/api/voice/synthesize", json={"text": "Hello"}, headers=headers)
        assert ok_res.status_code == 200

        rl_res = await api.post("/api/voice/synthesize", json={"text": "Hello again"}, headers=headers)
        assert rl_res.status_code == 429
        assert rl_res.json()["error"]["code"] == "rate_limit_exceeded"

    await client.aclose()
