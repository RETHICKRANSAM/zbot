from __future__ import annotations

import httpx
import pytest

from tests.conftest import USER_A_ID, make_jwt, sse_bytes
from tests.test_chat_streaming import parse_sse_events


@pytest.mark.asyncio
async def test_429_retries_with_backoff_and_succeeds(make_test_app) -> None:
    """F6: Simulated HTTP 429 retries with backoff and succeeds when upstream recovers."""
    attempts = 0

    def flaky_429_handler(_request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts <= 2:
            return httpx.Response(
                429,
                headers={"Retry-After": "0.01"},
                json={"error": {"message": "Rate limit exceeded"}},
            )
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=sse_bytes(["Recovered after retry!"]),
        )

    app, client = make_test_app(llm_handler=flaky_429_handler, llm_max_retries=2)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        res = await api.post("/api/chat/stream", json={"content": "Test 429"}, headers=headers)
        assert res.status_code == 200
        events = parse_sse_events(res.text)
        retry_events = [data for name, data in events if name == "retry"]
        assert len(retry_events) == 2
        assert retry_events[0]["reason"] == "rate_limit"
        done = next(data for name, data in events if name == "done")
        assert done["message"]["content"] == "Recovered after retry!"
        assert attempts == 3

    await client.aclose()


@pytest.mark.asyncio
async def test_429_exhausted_returns_clear_message(make_test_app) -> None:
    """F6: Simulated persistent 429 retries up to limit, then returns a clear user-facing error."""
    attempts = 0

    def always_429_handler(_request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        return httpx.Response(
            429,
            headers={"Retry-After": "0.01"},
            json={"error": {"message": "Rate limit exceeded"}},
        )

    app, client = make_test_app(llm_handler=always_429_handler, llm_max_retries=2)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        res = await api.post("/api/chat/stream", json={"content": "Test persistent 429"}, headers=headers)
        assert res.status_code == 200
        events = parse_sse_events(res.text)
        retry_events = [data for name, data in events if name == "retry"]
        assert len(retry_events) == 2
        err = next(data for name, data in events if name == "error")
        assert err["code"] == "llm_rate_limited"
        assert "rate-limited" in err["message"].lower()
        assert attempts == 3

    await client.aclose()
