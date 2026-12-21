from __future__ import annotations

import asyncio
import logging
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from google.genai import errors as genai_errors

from app.services.llm_service import (
    _compute_backoff_with_jitter,
    classify_gemini_api_error,
)
from tests.conftest import USER_A_ID, make_jwt
from tests.test_chat_streaming import parse_sse_events


def _make_chunk(text: str = "", finish_reason: str | None = None) -> Any:
    parts = [SimpleNamespace(text=text, thought=False)] if text else []
    candidate = SimpleNamespace(
        content=SimpleNamespace(parts=parts),
        grounding_metadata=None,
        finish_reason=finish_reason,
    )
    return SimpleNamespace(candidates=[candidate])


class FakeGenAIClient:
    def __init__(self, handler) -> None:
        async def _generate_content_stream(**kwargs: Any):
            return handler(kwargs)

        self.aio = SimpleNamespace(
            models=SimpleNamespace(generate_content_stream=_generate_content_stream)
        )


def _gemini_app(make_test_app, **overrides: Any):
    defaults: dict[str, Any] = {
        "llm_provider": "gemini",
        "llm_base_url": "https://generativelanguage.googleapis.com/v1beta/openai",
        "llm_api_key": "AQ.test-gemini-error-diagnosis-key",
        "llm_default_model": "gemini-3.5-flash-lite",
        "llm_available_models": "gemini-3.5-flash-lite,gemini-flash-lite-latest",
        "llm_max_retries": 2,
        "llm_retry_base_delay_seconds": 0.01,
        "feature_web_search": False,
    }
    defaults.update(overrides)
    return make_test_app(**defaults)


@pytest.mark.parametrize(
    ("code", "status", "message", "expected_category", "expected_retry"),
    [
        (400, "INVALID_ARGUMENT", "Malformed content payload", "bad_request", False),
        (401, "UNAUTHENTICATED", "API key not valid. Please pass a valid key.", "auth_error", False),
        (403, "PERMISSION_DENIED", "Caller does not have permission", "permission_error", False),
        (404, "NOT_FOUND", "models/missing-model is not found", "unsupported_model", False),
        (408, "REQUEST_TIMEOUT", "Request timeout reached", "request_timeout", True),
        (429, "RESOURCE_EXHAUSTED", "Rate limit per minute reached", "rate_limited", True),
        (429, "RESOURCE_EXHAUSTED", "You exceeded your current quota, check billing", "quota_exhausted", False),
        (500, "INTERNAL", "Internal error encountered.", "transient_unavailable", True),
        (502, "BAD_GATEWAY", "Bad gateway from backend", "transient_unavailable", True),
        (503, "UNAVAILABLE", "The model is overloaded.", "transient_unavailable", True),
        (504, "DEADLINE_EXCEEDED", "Gateway deadline exceeded", "transient_unavailable", True),
    ],
)
def test_classify_gemini_api_error_matrix(
    code: int,
    status: str,
    message: str,
    expected_category: str,
    expected_retry: bool,
) -> None:
    """HTTP 400/401/403/404/408/429/500/502/503/504 classify cleanly with distinct retry behavior."""
    exc = genai_errors.APIError(code, {"error": {"code": code, "message": message, "status": status}})
    classified = classify_gemini_api_error(exc, for_search=False)
    assert classified.http_code == code
    assert classified.category == expected_category
    assert classified.should_retry is expected_retry
    assert "web search" not in classified.user_message.lower()


def test_backoff_with_jitter_is_bounded_and_non_deterministic() -> None:
    """Jitter stays within [0.5*cap, cap], never exceeds 3.0s, and introduces randomness."""
    samples = [_compute_backoff_with_jitter(1.0, 2, max_cap=3.0) for _ in range(12)]
    assert all(1.5 <= val <= 3.0 for val in samples)
    assert len(set(samples)) > 1
    assert _compute_backoff_with_jitter(0.0, 3) == 0.0


@pytest.mark.asyncio
async def test_phase6_normal_streaming_short_long_tamil_tanglish_requests(make_test_app) -> None:
    """Covers Phase 6 cases 1-6: normal, streaming, short, long, Tamil, and Tanglish Gemini requests."""
    captured: list[dict[str, Any]] = []

    def ok_handler(kwargs: dict[str, Any]):
        captured.append(kwargs)

        async def gen():
            yield _make_chunk("First chunk ")
            yield _make_chunk("second chunk.", finish_reason="STOP")

        return gen()

    app, client = _gemini_app(make_test_app)
    app.state.genai_client_factory = lambda _k, _t: FakeGenAIClient(ok_handler)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    prompts = [
        ("short", "Hi"),
        ("long", "Explain distributed consensus cleanly. " * 120),
        ("tamil", "பயன்பாட்டு இடைமுகத்தில் API பிழைகளை எவ்வாறு கையாள்வது?"),
        ("tanglish", "Enaku Gemini API error handling easy ah explain pannu."),
    ]

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        # 1. Normal synchronous Gemini request
        norm_res = await api.post("/api/chat", json={"content": "Ping Gemini"}, headers=headers)
        assert norm_res.status_code == 200
        assert norm_res.json()["assistant_message"]["status"] == "completed"
        assert norm_res.json()["assistant_message"]["content"] == "First chunk second chunk."

        # 2-6. Streaming short, long, Tamil, and Tanglish requests
        for _, prompt_text in prompts:
            res = await api.post("/api/chat/stream", json={"content": prompt_text}, headers=headers)
            assert res.status_code == 200
            events = parse_sse_events(res.text)
            deltas = [d["text"] for name, d in events if name == "delta"]
            done = next(d for name, d in events if name == "done")
            assert deltas == ["First chunk ", "second chunk."]
            assert done["status"] == "completed"

    await client.aclose()


@pytest.mark.asyncio
async def test_phase6_invalid_model_and_auth_config_validation_do_not_retry_or_leak(
    make_test_app, caplog: pytest.LogCaptureFixture
) -> None:
    """Covers Phase 6 cases 7 & 10: 404 invalid model & 401/missing auth fail immediately with safe logs."""
    attempts = 0

    def missing_model_handler(_kwargs: dict[str, Any]):
        nonlocal attempts
        attempts += 1
        raise genai_errors.APIError(
            404,
            {
                "error": {
                    "code": 404,
                    "message": "models/nonexistent-gemini is not found for key AQ.test-gemini-error-diagnosis-key",
                    "status": "NOT_FOUND",
                }
            },
        )

    caplog.set_level(logging.WARNING, logger="zchatbot.llm")
    app, client = _gemini_app(
        make_test_app,
        llm_default_model="nonexistent-gemini",
        llm_available_models="nonexistent-gemini",
    )
    app.state.genai_client_factory = lambda _k, _t: FakeGenAIClient(missing_model_handler)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}", "X-Request-Id": "req-corr-404"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        res = await api.post("/api/chat/stream", json={"content": "Hello"}, headers=headers)
        assert res.status_code == 200
        assert res.headers.get("x-request-id") == "req-corr-404"
        events = parse_sse_events(res.text)
        err = next(d for name, d in events if name == "error")
        assert err["code"] == "llm_request_error"
        assert "not found" in err["message"].lower()
        assert "AQ.test-gemini-error-diagnosis-key" not in res.text
        assert attempts == 1  # Zero wasted retries on 404 NOT_FOUND

    log_blob = "\n".join(r.getMessage() for r in caplog.records)
    assert "correlation_id=req-corr-404" in log_blob
    assert "http_code=404" in log_blob
    assert "duration_ms=" in log_blob
    assert "retry_count=0/2" in log_blob
    assert "AQ.test-gemini-error-diagnosis-key" not in log_blob
    await client.aclose()

    # Auth configuration validation: empty key returns 503 llm_not_configured immediately
    app_no_key, client_no_key = _gemini_app(make_test_app, llm_api_key="")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app_no_key), base_url="http://test") as api:
        no_key_res = await api.post("/api/chat", json={"content": "Hello"}, headers=headers)
        assert no_key_res.status_code == 503
        assert no_key_res.json()["error"]["code"] == "llm_not_configured"
    await client_no_key.aclose()

    # Auth failure 401 UNAUTHENTICATED fails immediately with 0 retries -> llm_auth_error
    auth_attempts = 0

    def bad_auth_handler(_kwargs: dict[str, Any]):
        nonlocal auth_attempts
        auth_attempts += 1
        raise genai_errors.APIError(
            401,
            {"error": {"code": 401, "message": "Invalid credentials AQ.secret", "status": "UNAUTHENTICATED"}},
        )

    app_bad_auth, client_bad_auth = _gemini_app(make_test_app)
    app_bad_auth.state.genai_client_factory = lambda _k, _t: FakeGenAIClient(bad_auth_handler)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app_bad_auth), base_url="http://test") as api:
        bad_auth_res = await api.post("/api/chat", json={"content": "Hello"}, headers=headers)
        assert bad_auth_res.status_code == 502
        assert bad_auth_res.json()["error"]["code"] == "llm_auth_error"
        assert "AQ.secret" not in bad_auth_res.text
        assert auth_attempts == 1
    await client_bad_auth.aclose()


@pytest.mark.asyncio
async def test_phase6_simulated_timeout_transient_retry_partial_error_and_cancellation(make_test_app) -> None:
    """Covers Phase 6 cases 8 & 9 + Phase 5 partial error safety, no duplicate messages, and Stop cancellation."""
    # 1. HTTP 408 timeout retries cleanly and succeeds without duplicate messages
    calls_408 = 0

    def handler_408_then_ok(_kwargs: dict[str, Any]):
        nonlocal calls_408
        calls_408 += 1
        if calls_408 == 1:
            raise genai_errors.APIError(
                408,
                {"error": {"code": 408, "message": "Request timeout", "status": "REQUEST_TIMEOUT"}},
            )

        async def gen():
            yield _make_chunk("Recovered after 408.", finish_reason="STOP")

        return gen()

    app1, client1 = _gemini_app(make_test_app)
    app1.state.genai_client_factory = lambda _k, _t: FakeGenAIClient(handler_408_then_ok)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app1), base_url="http://test") as api:
        r_ok = await api.post("/api/chat/stream", json={"content": "Retry 408 test"}, headers=headers)
        events = parse_sse_events(r_ok.text)
        retry_ev = [d for n, d in events if n == "retry"]
        done_ev = next(d for n, d in events if n == "done")
        meta_ev = next(d for n, d in events if n == "meta")
        assert len(retry_ev) == 1
        assert retry_ev[0]["reason"] == "timeout"
        assert done_ev["message"]["content"] == "Recovered after 408."
        detail = await api.get(f"/api/conversations/{meta_ev['conversation']['id']}", headers=headers)
        assert len(detail.json()["messages"]) == 2  # Exactly 1 user + 1 assistant, zero duplicates
    await client1.aclose()

    # 2. Exhausted HTTP 408 returns 504 llm_timeout on normal chat
    def always_408(_kwargs: dict[str, Any]):
        raise genai_errors.APIError(
            408,
            {"error": {"code": 408, "message": "Upstream timeout", "status": "REQUEST_TIMEOUT"}},
        )

    app_to, client_to = _gemini_app(make_test_app, llm_max_retries=1)
    app_to.state.genai_client_factory = lambda _k, _t: FakeGenAIClient(always_408)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app_to), base_url="http://test") as api:
        r_to = await api.post("/api/chat", json={"content": "Timeout test"}, headers=headers)
        assert r_to.status_code == 504
        assert r_to.json()["error"]["code"] == "llm_timeout"
    await client_to.aclose()

    # 3. Error AFTER partial chunk does NOT retry/duplicate and persists status='error' with partial_content
    partial_calls = 0

    def partial_then_503(_kwargs: dict[str, Any]):
        nonlocal partial_calls
        partial_calls += 1

        async def gen():
            yield _make_chunk("Partial output before failure. ")
            raise genai_errors.APIError(
                503,
                {"error": {"code": 503, "message": "Service unavailable mid-stream", "status": "UNAVAILABLE"}},
            )

        return gen()

    app_part, client_part = _gemini_app(make_test_app)
    app_part.state.genai_client_factory = lambda _k, _t: FakeGenAIClient(partial_then_503)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app_part), base_url="http://test") as api:
        r_part = await api.post("/api/chat/stream", json={"content": "Partial stream test"}, headers=headers)
        events = parse_sse_events(r_part.text)
        assert partial_calls == 1  # Never retries once partial text was emitted
        meta_ev = next(d for n, d in events if n == "meta")
        err_ev = next(d for n, d in events if n == "error")
        assert err_ev["partial_content"] == "Partial output before failure. "
        detail = await api.get(f"/api/conversations/{meta_ev['conversation']['id']}", headers=headers)
        saved_asst = detail.json()["messages"][-1]
        assert saved_asst["status"] == "error"
        assert saved_asst["content"] == "Partial output before failure. "
    await client_part.aclose()

    # 4. Stop generation cancels retry backoff cleanly without invoking another upstream call
    retry_started = asyncio.Event()
    retry_calls = 0

    def slow_503_handler(_kwargs: dict[str, Any]):
        nonlocal retry_calls
        retry_calls += 1
        retry_started.set()
        raise genai_errors.APIError(
            503,
            {"error": {"code": 503, "message": "Transient load", "status": "UNAVAILABLE"}},
        )

    app_stop, client_stop = _gemini_app(
        make_test_app, llm_max_retries=3, llm_retry_base_delay_seconds=2.0
    )
    app_stop.state.genai_client_factory = lambda _k, _t: FakeGenAIClient(slow_503_handler)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app_stop), base_url="http://test") as api:
        stream_task = asyncio.create_task(
            api.post("/api/chat/stream", json={"content": "Stop during backoff"}, headers=headers)
        )
        await asyncio.wait_for(retry_started.wait(), timeout=2.0)
        from app.services.chat_service import active_streams

        # Grab active stream entry registered for USER_A_ID
        for _ in range(40):
            entries = [(mid, e) for mid, e in active_streams._entries.items() if e.user_id == USER_A_ID]
            if entries:
                mid, entry = entries[0]
                stop_res = await api.post(
                    "/api/chat/stop",
                    json={"conversation_id": entry.conversation_id, "message_id": mid},
                    headers=headers,
                )
                assert stop_res.status_code == 200
                break
            await asyncio.sleep(0.01)

        r_stopped = await asyncio.wait_for(stream_task, timeout=2.0)
        done_ev = next(d for n, d in parse_sse_events(r_stopped.text) if n == "done")
        assert done_ev["status"] == "stopped"
        assert retry_calls == 1
    await client_stop.aclose()
