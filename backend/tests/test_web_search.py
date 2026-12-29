from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from google.genai import errors as genai_errors

from tests.conftest import USER_A_ID, make_jwt
from tests.test_chat_streaming import parse_sse_events


def make_chunk(
    text: str = "",
    *,
    queries: list[str] | None = None,
    web_sources: list[dict[str, str]] | None = None,
    finish_reason: str | None = None,
) -> Any:
    parts = [SimpleNamespace(text=text, thought=False)] if text else []
    chunks = [
        SimpleNamespace(
            web=SimpleNamespace(
                uri=s["uri"],
                title=s.get("title"),
                domain=s.get("domain"),
            )
        )
        for s in (web_sources or [])
    ]
    gm = (
        SimpleNamespace(
            web_search_queries=queries or [],
            grounding_chunks=chunks,
        )
        if (queries or web_sources)
        else None
    )
    candidate = SimpleNamespace(
        content=SimpleNamespace(parts=parts),
        grounding_metadata=gm,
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


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("prompt", "query", "reply", "source_title", "source_uri"),
    [
        (
            "Who is the richest person in the world right now?",
            "richest person in the world",
            "Elon Musk is currently ranked #1.",
            "Forbes Billionaires",
            "https://www.forbes.com/real-time-billionaires/",
        ),
        (
            "What are today's latest technology news?",
            "latest technology news today",
            "Major AI chip and software updates were announced today.",
            "TechCrunch",
            "https://techcrunch.com/",
        ),
        (
            "What are the latest AI developments?",
            "latest AI developments",
            "New multimodal reasoning models shipped this week.",
            "Ars Technica",
            "https://arstechnica.com/ai/",
        ),
        (
            "What is the current price of Bitcoin?",
            "current Bitcoin price USD",
            "Bitcoin is trading near $98,000 today.",
            "CoinDesk",
            "https://www.coindesk.com/price/bitcoin/",
        ),
    ],
)
async def test_realtime_queries_trigger_search_grounding_and_dedup_sources(
    make_test_app,
    prompt: str,
    query: str,
    reply: str,
    source_title: str,
    source_uri: str,
) -> None:
    """Real-time questions attach GoogleSearch tool and return deduplicated citations."""
    captured_calls: list[dict[str, Any]] = []

    def handler(kwargs: dict[str, Any]):
        captured_calls.append(kwargs)

        async def gen():
            yield make_chunk(
                reply,
                queries=[query, query],
                web_sources=[
                    {"title": source_title, "uri": source_uri, "domain": "example.com"},
                    {"title": "Duplicate", "uri": source_uri, "domain": "example.com"},
                    {"title": "Unsafe", "uri": "javascript:alert(1)", "domain": "bad"},
                ],
                finish_reason="STOP",
            )

        return gen()

    app, client = make_test_app(
        llm_provider="gemini",
        llm_base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        llm_default_model="gemini-3.5-flash-lite",
        llm_available_models="gemini-3.5-flash-lite,gemini-3.5-flash",
        feature_web_search=True,
    )
    app.state.genai_client_factory = lambda _k, _t: FakeGenAIClient(handler)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        res = await api.post("/api/chat/stream", json={"content": prompt}, headers=headers)
        assert res.status_code == 200
        events = parse_sse_events(res.text)

        search_events = [data for name, data in events if name == "search_status"]
        assert any(e["status"] == "searching" for e in search_events)
        assert any(e["status"] == "grounded" for e in search_events)

        done = next(data for name, data in events if name == "done")
        ws = done["message"]["metadata"]["web_search"]
        assert ws["status"] == "grounded"
        assert ws["queries"] == [query]
        assert len(ws["sources"]) == 1
        assert ws["sources"][0]["uri"] == source_uri
        assert ws["sources"][0]["title"] == source_title

        cfg = captured_calls[0]["config"]
        assert cfg.tools and cfg.tools[0].google_search is not None

        # Persisted citations survive conversation reload
        conv_id = done["message"]["conversation_id"]
        detail = await api.get(f"/api/conversations/{conv_id}", headers=headers)
        assert detail.status_code == 200
        saved_ws = detail.json()["messages"][-1]["metadata"]["web_search"]
        assert saved_ws["status"] == "grounded"
        assert saved_ws["sources"][0]["uri"] == source_uri

    await client.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "prompt",
    [
        "Hi!",
        "Hello, how are you?",
        "Write a Python function to check if a string is a palindrome.",
        "Explain how TCP handshakes work.",
    ],
)
async def test_normal_conversations_skip_google_search_tool(make_test_app, prompt: str) -> None:
    """Greetings, general knowledge, and coding questions do not trigger Google Search."""
    captured_tools: list[Any] = []

    def handler(kwargs: dict[str, Any]):
        captured_tools.append(kwargs["config"].tools)

        async def gen():
            yield make_chunk("Direct helpful reply.", finish_reason="STOP")

        return gen()

    app, client = make_test_app(
        llm_provider="gemini",
        llm_base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        llm_default_model="gemini-3.5-flash-lite",
        llm_available_models="gemini-3.5-flash-lite",
        feature_web_search=True,
    )
    app.state.genai_client_factory = lambda _k, _t: FakeGenAIClient(handler)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        res = await api.post("/api/chat/stream", json={"content": prompt}, headers=headers)
        assert res.status_code == 200
        events = parse_sse_events(res.text)
        assert [d for n, d in events if n == "search_status"] == []
        assert captured_tools == [None]

        done = next(d for n, d in events if n == "done")
        ws = done["message"]["metadata"]["web_search"]
        assert ws["status"] == "direct"
        assert ws["sources"] == []

    await client.aclose()


@pytest.mark.asyncio
async def test_followup_search_preserves_context_and_ignores_greetings(make_test_app) -> None:
    """Follow-ups use search when relevant while subsequent 'Thanks' skips search."""
    captured_calls: list[dict[str, Any]] = []
    turn = 0

    def handler(kwargs: dict[str, Any]):
        nonlocal turn
        turn += 1
        captured_calls.append(kwargs)

        async def gen():
            if turn == 1:
                yield make_chunk(
                    "Elon Musk is the richest person.",
                    queries=["richest person in the world"],
                    web_sources=[{"title": "Forbes", "uri": "https://forbes.com/billionaires"}],
                    finish_reason="STOP",
                )
            elif turn == 2:
                yield make_chunk(
                    "His net worth is estimated around $340B.",
                    queries=["Elon Musk current net worth"],
                    web_sources=[{"title": "Bloomberg", "uri": "https://bloomberg.com/billionaires"}],
                    finish_reason="STOP",
                )
            else:
                yield make_chunk("You're welcome!", finish_reason="STOP")

        return gen()

    app, client = make_test_app(
        llm_provider="gemini",
        llm_base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        llm_default_model="gemini-3.5-flash-lite",
        llm_available_models="gemini-3.5-flash-lite",
        feature_web_search=True,
    )
    app.state.genai_client_factory = lambda _k, _t: FakeGenAIClient(handler)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        r1 = await api.post(
            "/api/chat/stream",
            json={"content": "Who is the richest person in the world?"},
            headers=headers,
        )
        conv_id = next(d for n, d in parse_sse_events(r1.text) if n == "meta")["conversation"]["id"]

        r2 = await api.post(
            "/api/chat/stream",
            json={"conversation_id": conv_id, "content": "What is his net worth?"},
            headers=headers,
        )
        events2 = parse_sse_events(r2.text)
        assert any(d["status"] == "searching" for n, d in events2 if n == "search_status")
        assert captured_calls[1]["config"].tools is not None
        assert len(captured_calls[1]["contents"]) == 3

        # Greeting after search turn does NOT trigger search tool
        r3 = await api.post(
            "/api/chat/stream",
            json={"conversation_id": conv_id, "content": "Thanks!"},
            headers=headers,
        )
        events3 = parse_sse_events(r3.text)
        assert captured_calls[2]["config"].tools is None
        assert next(d for n, d in events3 if n == "done")["message"]["metadata"]["web_search"]["status"] == "direct"

    await client.aclose()


@pytest.mark.asyncio
async def test_quota_exhausted_does_not_retry_repeatedly_and_falls_back(make_test_app) -> None:
    """Hard 429 RESOURCE_EXHAUSTED quota error does not retry repeatedly; emits quota_exhausted."""
    call_tools: list[bool] = []

    def handler(kwargs: dict[str, Any]):
        has_search_tool = bool(kwargs["config"].tools)
        call_tools.append(has_search_tool)
        if has_search_tool:
            raise genai_errors.APIError(
                429,
                {
                    "error": {
                        "code": 429,
                        "message": "You exceeded your current quota, please check your plan and billing details.",
                        "status": "RESOURCE_EXHAUSTED",
                    }
                },
            )

        async def gen():
            yield make_chunk("Live search quota is exhausted; I cannot verify current prices.", finish_reason="STOP")

        return gen()

    app, client = make_test_app(
        llm_provider="gemini",
        llm_base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        llm_default_model="gemini-3.5-flash-lite",
        llm_available_models="gemini-3.5-flash-lite",
        llm_max_retries=3,
        llm_retry_base_delay_seconds=0.01,
        feature_web_search=True,
    )
    app.state.genai_client_factory = lambda _k, _t: FakeGenAIClient(handler)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        res = await api.post(
            "/api/chat/stream",
            json={"content": "What is the current price of Bitcoin?"},
            headers=headers,
        )
        assert res.status_code == 200
        events = parse_sse_events(res.text)

        # Zero wasted retries on plan/billing quota exhaustion
        assert [d for n, d in events if n == "retry"] == []
        assert call_tools == [True, False]

        quota_events = [d for n, d in events if n == "search_status" and d.get("status") == "quota_exhausted"]
        assert len(quota_events) == 1
        done = next(d for n, d in events if n == "done")
        assert done["message"]["metadata"]["web_search"]["status"] == "quota_exhausted"
        assert done["message"]["metadata"]["web_search"]["sources"] == []

    await client.aclose()


@pytest.mark.asyncio
async def test_temporary_rate_limit_retries_with_backoff_then_marks_unavailable(make_test_app) -> None:
    """Temporary rate limits retry with exponential backoff; if exhausted, emit unavailable."""
    call_tools: list[bool] = []

    def handler(kwargs: dict[str, Any]):
        has_search_tool = bool(kwargs["config"].tools)
        call_tools.append(has_search_tool)
        if has_search_tool:
            raise genai_errors.APIError(
                429,
                {
                    "error": {
                        "code": 429,
                        "message": "Rate limit reached: too many requests per minute, slow down.",
                        "status": "RESOURCE_EXHAUSTED",
                    }
                },
            )

        async def gen():
            yield make_chunk("Web search is temporarily busy.", finish_reason="STOP")

        return gen()

    app, client = make_test_app(
        llm_provider="gemini",
        llm_base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        llm_default_model="gemini-3.5-flash-lite",
        llm_available_models="gemini-3.5-flash-lite",
        llm_max_retries=2,
        llm_retry_base_delay_seconds=0.01,
        feature_web_search=True,
    )
    app.state.genai_client_factory = lambda _k, _t: FakeGenAIClient(handler)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        res = await api.post(
            "/api/chat/stream",
            json={"content": "What are today's latest technology news?"},
            headers=headers,
        )
        assert res.status_code == 200
        events = parse_sse_events(res.text)

        assert len([d for n, d in events if n == "retry"]) == 2
        assert call_tools == [True, True, True, False]
        unavail_events = [d for n, d in events if n == "search_status" and d.get("status") == "unavailable"]
        assert len(unavail_events) == 1

    await client.aclose()


@pytest.mark.asyncio
async def test_permission_and_unsupported_model_errors_classified_without_retry(make_test_app) -> None:
    """403 permission error and unsupported model skip retries and fall back cleanly."""
    call_count = 0

    def perm_handler(kwargs: dict[str, Any]):
        nonlocal call_count
        call_count += 1
        if kwargs["config"].tools:
            raise genai_errors.APIError(
                403,
                {"error": {"code": 403, "message": "Permission denied for google_search tool", "status": "PERMISSION_DENIED"}},
            )

        async def gen():
            yield make_chunk("Answered without search.", finish_reason="STOP")

        return gen()

    app, client = make_test_app(
        llm_provider="gemini",
        llm_base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        llm_default_model="gemini-3.5-flash-lite",
        llm_available_models="gemini-3.5-flash-lite,gemini-2.5-flash-preview-tts",
        llm_max_retries=2,
        feature_web_search=True,
    )
    app.state.genai_client_factory = lambda _k, _t: FakeGenAIClient(perm_handler)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        r1 = await api.post("/api/chat/stream", json={"content": "Latest AI news today"}, headers=headers)
        assert r1.status_code == 200
        events1 = parse_sse_events(r1.text)
        assert call_count == 2  # 1 failed search + 1 fallback, 0 retries
        assert any(d["status"] == "unavailable" for n, d in events1 if n == "search_status")

        # Model capability registry skips GoogleSearch tool upfront on unsupported TTS model
        await api.patch("/api/settings", json={"model": "gemini-2.5-flash-preview-tts"}, headers=headers)
        call_count = 0
        r2 = await api.post("/api/chat/stream", json={"content": "What is the current Bitcoin price?"}, headers=headers)
        assert r2.status_code == 200
        events2 = parse_sse_events(r2.text)
        assert call_count == 1  # Only plain inference ran, never attempted unsupported search tool
        assert any(
            d["status"] == "unavailable" and "does not support" in (d.get("message") or "")
            for n, d in events2
            if n == "search_status"
        )

    await client.aclose()


@pytest.mark.asyncio
async def test_invalid_api_key_is_not_misclassified_as_quota_exhausted(make_test_app) -> None:
    """401 / invalid API key returns llm_auth_error cleanly without fake fallback."""

    def bad_key_handler(_kwargs: dict[str, Any]):
        raise genai_errors.APIError(
            400,
            {"error": {"code": 400, "message": "API key not valid. Please pass a valid API key.", "status": "INVALID_ARGUMENT"}},
        )

    app, client = make_test_app(
        llm_provider="gemini",
        llm_base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        llm_default_model="gemini-3.5-flash-lite",
        llm_available_models="gemini-3.5-flash-lite",
        feature_web_search=True,
    )
    app.state.genai_client_factory = lambda _k, _t: FakeGenAIClient(bad_key_handler)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        res = await api.post("/api/chat/stream", json={"content": "Current Bitcoin price?"}, headers=headers)
        assert res.status_code == 200
        events = parse_sse_events(res.text)
        err = next(d for n, d in events if n == "error")
        assert err["code"] == "llm_auth_error"

    await client.aclose()


@pytest.mark.asyncio
async def test_tavily_search_grounded_deduplicates_sources_and_disables_google_search_tool(make_test_app) -> None:
    """Tavily grounds real-time queries with deduplicated http(s) sources without calling Gemini GoogleSearch tool."""
    captured_queries: list[str] = []
    captured_gemini_calls: list[dict[str, Any]] = []

    def tavily_handler(request: httpx.Request) -> httpx.Response:
        assert request.headers.get("authorization") == "Bearer tvly-test-secret-key"
        body = json.loads(request.content.decode("utf-8"))
        captured_queries.append(body["query"])
        return httpx.Response(
            200,
            json={
                "results": [
                    {
                        "title": "Forbes Billionaires List",
                        "url": "https://www.forbes.com/real-time-billionaires/",
                        "content": "Elon Musk tops the real-time billionaires ranking.",
                    },
                    {
                        "title": "Forbes Duplicate",
                        "url": "https://www.forbes.com/real-time-billionaires/",
                        "content": "Duplicate URL should be deduplicated.",
                    },
                    {
                        "title": "Unsafe Script Link",
                        "url": "javascript:alert(1)",
                        "content": "Must be filtered out.",
                    },
                    {
                        "title": "Bloomberg Billionaires Index",
                        "url": "https://www.bloomberg.com/billionaires/",
                        "content": "Daily wealth estimates.",
                    },
                ]
            },
        )

    def gemini_handler(kwargs: dict[str, Any]):
        captured_gemini_calls.append(kwargs)
        assert not kwargs["config"].tools
        sys_inst = str(kwargs["config"].system_instruction or "")
        assert "<web_search_results>" in sys_inst
        assert "Elon Musk tops the real-time billionaires ranking." in sys_inst

        async def gen():
            yield make_chunk("According to live search results, Elon Musk leads the rankings.", finish_reason="STOP")

        return gen()

    app, client = make_test_app(
        tavily_handler=tavily_handler,
        llm_provider="gemini",
        llm_base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        llm_default_model="gemini-3.5-flash-lite",
        llm_available_models="gemini-3.5-flash-lite",
        feature_web_search=True,
        web_search_provider="tavily",
        web_search_api_key="tvly-test-secret-key",
    )
    app.state.genai_client_factory = lambda _k, _t: FakeGenAIClient(gemini_handler)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        res = await api.post(
            "/api/chat/stream",
            json={"content": "Who is the richest person in the world right now?"},
            headers=headers,
        )
        assert res.status_code == 200
        assert "tvly-test-secret-key" not in res.text
        events = parse_sse_events(res.text)

        search_events = [d for n, d in events if n == "search_status"]
        assert [e["status"] for e in search_events] == ["searching", "grounded"]
        assert search_events[1]["message"] == "Web search completed."
        sources = search_events[1]["sources"]
        assert [s["uri"] for s in sources] == [
            "https://www.forbes.com/real-time-billionaires/",
            "https://www.bloomberg.com/billionaires/",
        ]

        done = next(d for n, d in events if n == "done")
        ws_meta = done["message"]["metadata"]["web_search"]
        assert ws_meta["status"] == "grounded"
        assert len(ws_meta["sources"]) == 2
        assert len(captured_queries) == 1
        assert len(captured_gemini_calls) == 1

    await client.aclose()


@pytest.mark.asyncio
async def test_tavily_skips_greetings_and_coding_questions(make_test_app) -> None:
    """Greetings and timeless programming prompts skip Tavily and save direct status."""
    tavily_calls = 0

    def tavily_handler(_request: httpx.Request) -> httpx.Response:
        nonlocal tavily_calls
        tavily_calls += 1
        return httpx.Response(500, json={"error": "should not be called"})

    def gemini_handler(_kwargs: dict[str, Any]):
        async def gen():
            yield make_chunk("Direct answer without web search.", finish_reason="STOP")

        return gen()

    app, client = make_test_app(
        tavily_handler=tavily_handler,
        llm_provider="gemini",
        llm_base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        llm_default_model="gemini-3.5-flash-lite",
        llm_available_models="gemini-3.5-flash-lite",
        feature_web_search=True,
        web_search_provider="tavily",
        web_search_api_key="tvly-test-secret-key",
    )
    app.state.genai_client_factory = lambda _k, _t: FakeGenAIClient(gemini_handler)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        for prompt in ("hii", "Explain how Python decorators work"):
            res = await api.post("/api/chat/stream", json={"content": prompt}, headers=headers)
            assert res.status_code == 200
            events = parse_sse_events(res.text)
            assert [d for n, d in events if n == "search_status"] == []
            done = next(d for n, d in events if n == "done")
            assert done["message"]["metadata"]["web_search"]["status"] == "direct"

    assert tavily_calls == 0
    await client.aclose()


@pytest.mark.asyncio
async def test_tavily_followup_contextualizes_prior_turn(make_test_app) -> None:
    """Ambiguous follow-up prompts include subject context from the previous grounded turn."""
    queries: list[str] = []

    def tavily_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        queries.append(body["query"])
        return httpx.Response(
            200,
            json={
                "results": [
                    {
                        "title": "Forbes Profile",
                        "url": "https://www.forbes.com/profile/elon-musk/",
                        "content": "Elon Musk net worth details.",
                    }
                ]
            },
        )

    def gemini_handler(kwargs: dict[str, Any]):
        turn_count = len(kwargs["contents"])

        async def gen():
            if turn_count == 1:
                yield make_chunk("Elon Musk is currently the richest person in the world.", finish_reason="STOP")
            else:
                yield make_chunk("His estimated net worth is updated on Forbes.", finish_reason="STOP")

        return gen()

    app, client = make_test_app(
        tavily_handler=tavily_handler,
        llm_provider="gemini",
        llm_base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        llm_default_model="gemini-3.5-flash-lite",
        llm_available_models="gemini-3.5-flash-lite",
        feature_web_search=True,
        web_search_provider="tavily",
        web_search_api_key="tvly-test-secret-key",
    )
    app.state.genai_client_factory = lambda _k, _t: FakeGenAIClient(gemini_handler)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        r1 = await api.post(
            "/api/chat/stream",
            json={"content": "Who is the richest person in the world?"},
            headers=headers,
        )
        events1 = parse_sse_events(r1.text)
        conv_id = next(d for n, d in events1 if n == "meta")["conversation"]["id"]

        r2 = await api.post(
            "/api/chat/stream",
            json={"conversation_id": conv_id, "content": "What is his net worth?"},
            headers=headers,
        )
        events2 = parse_sse_events(r2.text)
        assert [e["status"] for n, e in events2 if n == "search_status"] == ["searching", "grounded"]
        assert len(queries) == 2
        assert "Elon Musk" in queries[1]
        assert "net worth" in queries[1].lower()

    await client.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("scenario", "expected_status", "expected_calls"),
    [
        ("quota_429", "quota_exhausted", 1),
        ("rate_limit_429", "unavailable", 3),
        ("auth_401", "unavailable", 1),
        ("timeout", "unavailable", 3),
    ],
)
async def test_tavily_failure_modes_fallback_gracefully(
    make_test_app,
    scenario: str,
    expected_status: str,
    expected_calls: int,
) -> None:
    """Tavily quota, rate-limit, auth, and timeout errors fall back cleanly without leaking secrets."""
    calls = 0

    def tavily_handler(_request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if scenario == "quota_429":
            return httpx.Response(429, json={"detail": {"error": "Plan monthly usage limit exceeded."}})
        if scenario == "rate_limit_429":
            return httpx.Response(429, json={"detail": {"error": "Too many requests right now."}})
        if scenario == "auth_401":
            return httpx.Response(401, json={"detail": {"error": "Invalid API key tvly-test-secret-key"}})
        raise httpx.ReadTimeout("Tavily request timed out")

    def gemini_handler(kwargs: dict[str, Any]):
        sys_inst = str(kwargs["config"].system_instruction or "")
        assert "Live Google Search is currently unavailable for this turn" in sys_inst
        assert "tvly-test-secret-key" not in sys_inst

        async def gen():
            yield make_chunk("I cannot check live prices because web search is currently unavailable.", finish_reason="STOP")

        return gen()

    app, client = make_test_app(
        tavily_handler=tavily_handler,
        llm_provider="gemini",
        llm_base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        llm_default_model="gemini-3.5-flash-lite",
        llm_available_models="gemini-3.5-flash-lite",
        llm_max_retries=2,
        llm_retry_base_delay_seconds=0.01,
        feature_web_search=True,
        web_search_provider="tavily",
        web_search_api_key="tvly-test-secret-key",
    )
    app.state.genai_client_factory = lambda _k, _t: FakeGenAIClient(gemini_handler)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        res = await api.post(
            "/api/chat/stream",
            json={"content": "What is the current price of Bitcoin?"},
            headers=headers,
        )
        assert res.status_code == 200
        assert "tvly-test-secret-key" not in res.text
        events = parse_sse_events(res.text)
        search_events = [d for n, d in events if n == "search_status"]
        assert [e["status"] for e in search_events] == ["searching", expected_status]
        done = next(d for n, d in events if n == "done")
        assert done["message"]["metadata"]["web_search"]["status"] == expected_status
        assert done["message"]["metadata"]["web_search"]["sources"] == []

    assert calls == expected_calls
    await client.aclose()


@pytest.mark.asyncio
async def test_topic_shift_isolates_unrelated_search_history_and_preserves_followups(make_test_app) -> None:
    """An independent request after a search turn skips search and isolates unrelated prior search topics."""
    tavily_queries: list[str] = []
    gemini_turns: list[dict[str, Any]] = []

    def tavily_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        tavily_queries.append(body["query"])
        return httpx.Response(
            200,
            json={
                "results": [
                    {
                        "title": "Forbes Billionaires",
                        "url": "https://www.forbes.com/real-time-billionaires/",
                        "content": "Elon Musk leads the real-time ranking.",
                    }
                ]
            },
        )

    def gemini_handler(kwargs: dict[str, Any]):
        gemini_turns.append(kwargs)
        turn = len(gemini_turns)

        async def gen():
            if turn == 1:
                yield make_chunk("Elon Musk is currently the richest person.", finish_reason="STOP")
            elif turn == 2:
                yield make_chunk("```python\nprint('Hello, World!')\n```", finish_reason="STOP")
            elif turn == 3:
                yield make_chunk("You can wrap it in a function with try/except.", finish_reason="STOP")
            else:
                yield make_chunk("Bitcoin is trading near $98,000.", finish_reason="STOP")

        return gen()

    app, client = make_test_app(
        tavily_handler=tavily_handler,
        llm_provider="gemini",
        llm_base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        llm_default_model="gemini-3.5-flash-lite",
        llm_available_models="gemini-3.5-flash-lite",
        feature_web_search=True,
        web_search_provider="tavily",
        web_search_api_key="tvly-test-secret-key",
    )
    app.state.genai_client_factory = lambda _k, _t: FakeGenAIClient(gemini_handler)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        # Turn 1: Grounded search query
        r1 = await api.post("/api/chat/stream", json={"content": "Who is the richest person?"}, headers=headers)
        events1 = parse_sse_events(r1.text)
        conv_id = next(d for n, d in events1 if n == "meta")["conversation"]["id"]
        assert len(tavily_queries) == 1

        # Turn 2: Completely independent Python coding request — must NOT search or carry Elon Musk history
        r2 = await api.post(
            "/api/chat/stream",
            json={"conversation_id": conv_id, "content": "Write a simple Python program."},
            headers=headers,
        )
        events2 = parse_sse_events(r2.text)
        assert [d for n, d in events2 if n == "search_status"] == []
        assert next(d for n, d in events2 if n == "done")["message"]["metadata"]["web_search"]["status"] == "direct"
        assert len(tavily_queries) == 1
        assert len(gemini_turns[1]["contents"]) == 1  # unrelated Turn 1 grounded history isolated away
        assert "Conversation Focus Instruction" in str(gemini_turns[1]["config"].system_instruction or "")

        # Turn 3: Genuine follow-up to the Python program keeps Turn 2 Python context without searching
        r3 = await api.post(
            "/api/chat/stream",
            json={"conversation_id": conv_id, "content": "Add error handling to it."},
            headers=headers,
        )
        events3 = parse_sse_events(r3.text)
        assert [d for n, d in events3 if n == "search_status"] == []
        turn3_texts = [c.parts[0].text for c in gemini_turns[2]["contents"]]
        assert "Write a simple Python program." in turn3_texts
        assert "```python\nprint('Hello, World!')\n```" in turn3_texts
        assert turn3_texts[-1] == "Add error handling to it."

        # Turn 4: Independent short real-time query does NOT glue prior Python/Elon Musk hint onto Tavily query
        r4 = await api.post(
            "/api/chat/stream",
            json={"conversation_id": conv_id, "content": "Bitcoin price today?"},
            headers=headers,
        )
        assert r4.status_code == 200
        assert len(tavily_queries) == 2
        assert tavily_queries[1] == "Bitcoin price today?"

    await client.aclose()


@pytest.mark.asyncio
async def test_assistant_greeting_never_prepended_to_search_query(make_test_app) -> None:
    """Regression: prior 'Hi! I'm Z Chatbot...' intro must never contaminate a Tavily search query."""
    tavily_payloads: list[dict[str, Any]] = []
    gemini_prompts: list[str] = []

    def tavily_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        tavily_payloads.append(body)
        return httpx.Response(
            200,
            json={
                "results": [
                    {
                        "title": "Reuters AI News",
                        "url": "https://www.reuters.com/technology/artificial-intelligence/",
                        "content": "Major AI policy update reported.",
                        "published_date": "2026-12-28T09:15:00Z",
                        "score": 0.91,
                    },
                    {
                        "title": "Undated Tech Note",
                        "url": "https://techcrunch.com/ai-note",
                        "content": "Summary of recent AI developer tools.",
                        "score": 0.84,
                    },
                ]
            },
        )

    def gemini_handler(kwargs: dict[str, Any]):
        turn_count = len(kwargs["contents"])
        sys_inst = str(kwargs["config"].system_instruction or "")
        gemini_prompts.append(sys_inst)

        async def gen():
            if turn_count == 1:
                yield make_chunk(
                    "Hi! I'm Z Chatbot, your friendly AI assistant. How can I help you today?",
                    finish_reason="STOP",
                )
            else:
                yield make_chunk("Latest AI updates include a policy report [1] and developer tool news [2].", finish_reason="STOP")

        return gen()

    app, client = make_test_app(
        tavily_handler=tavily_handler,
        llm_provider="gemini",
        llm_base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        llm_default_model="gemini-3.5-flash-lite",
        llm_available_models="gemini-3.5-flash-lite",
        feature_web_search=True,
        web_search_provider="tavily",
        web_search_api_key="tvly-test-secret-key",
    )
    app.state.genai_client_factory = lambda _k, _t: FakeGenAIClient(gemini_handler)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    latest_prompt = "Search the web for the latest AI technology news right now with sources"
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        r1 = await api.post("/api/chat/stream", json={"content": "hi"}, headers=headers)
        assert r1.status_code == 200
        conv_id = next(d for n, d in parse_sse_events(r1.text) if n == "meta")["conversation"]["id"]

        r2 = await api.post(
            "/api/chat/stream",
            json={"conversation_id": conv_id, "content": latest_prompt},
            headers=headers,
        )
        assert r2.status_code == 200
        events2 = parse_sse_events(r2.text)

    assert len(tavily_payloads) == 1
    sent_query = tavily_payloads[0]["query"]
    assert sent_query == latest_prompt
    assert "Z Chatbot" not in sent_query
    assert "Hi!" not in sent_query
    assert tavily_payloads[0].get("topic") == "news"

    grounded_event = next(d for n, d in events2 if n == "search_status" and d["status"] == "grounded")
    done_event = next(d for n, d in events2 if n == "done")
    assert grounded_event["queries"] == [sent_query]
    assert done_event["message"]["metadata"]["web_search"]["queries"] == [sent_query]

    sources = done_event["message"]["metadata"]["web_search"]["sources"]
    assert sources[0]["published_date"] == "2026-12-28"
    assert "published_date" not in sources[1]

    # Verify strict grounding prompt instructs inline [1]/[2] citations and forbids inventing facts/dates
    sys_prompt = gemini_prompts[1]
    assert "square-bracket numbers" in sys_prompt
    assert "Do NOT invent facts, model names, announcements, release dates" in sys_prompt
    assert "Published: 2026-12-28" in sys_prompt
    assert "Published: Not provided" in sys_prompt
    await client.aclose()


@pytest.mark.asyncio
async def test_followup_skips_boilerplate_intro_and_uses_factual_subject() -> None:
    from app.services.web_search_service import build_contextual_search_query

    history = [
        {"role": "user", "content": "Who is the CEO of Google?"},
        {
            "role": "assistant",
            "content": "Hi! I'm Z Chatbot. Sure! Here is what I found.\n\nSundar Pichai is the CEO of Google.",
        },
        {"role": "user", "content": "Where did he study?"},
    ]
    query = build_contextual_search_query("Where did he study?", history)
    assert "Sundar Pichai" in query
    assert "Where did he study?" in query
    assert "Z Chatbot" not in query
    assert "Here is what I found" not in query


@pytest.mark.asyncio
async def test_followup_blocks_tanglish_and_mixed_script_assistant_contamination() -> None:
    """Regression: Tanglish/mixed-script assistant text must never leak into English follow-up Tavily queries."""
    from app.services.web_search_service import build_contextual_search_query

    # 1. Prompt 5 -> Prompt 6 live production regression case (plural/topic follow-up)
    history_agents = [
        {"role": "user", "content": "Find the latest developments in autonomous AI agents."},
        {
            "role": "assistant",
            "content": "Autonomous AI agents-la romba mukkiyமான latest developments 2024-2026 periods la vandhurukku.",
        },
        {"role": "user", "content": "What about their latest announcements?"},
    ]
    q_agents = build_contextual_search_query("What about their latest announcements?", history_agents)
    assert q_agents == "autonomous AI agents — What about their latest announcements?"
    assert "mukkiy" not in q_agents
    assert "romba" not in q_agents
    assert "vandhurukku" not in q_agents

    # 2. Singular entity follow-up skips Tanglish assistant sentence and extracts clean English entity sentence
    history_entity = [
        {"role": "user", "content": "Who is Sundar Pichai?"},
        {
            "role": "assistant",
            "content": "Vanakkam! Sundar Pichai-oda profile romba inspiring-a irukku. Sundar Pichai is the CEO of Alphabet and Google.",
        },
        {"role": "user", "content": "What is his latest announcement?"},
    ]
    q_entity = build_contextual_search_query("What is his latest announcement?", history_entity)
    assert "Sundar Pichai is the CEO of Alphabet and Google." in q_entity
    assert "Vanakkam" not in q_entity
    assert "romba" not in q_entity

    # 3. Genuine Tamil follow-up preserves Tamil subject context cleanly
    history_tamil = [
        {"role": "user", "content": "இன்றைய AI செய்திகள் என்ன?"},
        {"role": "assistant", "content": "இன்று பல முக்கிய AI செய்திகள் வந்துள்ளன."},
        {"role": "user", "content": "இதுல முதல் செய்தியை இன்னும் விரிவாக சொல்லு."},
    ]
    q_tamil = build_contextual_search_query("இதுல முதல் செய்தியை இன்னும் விரிவாக சொல்லு.", history_tamil)
    assert "இன்றைய AI செய்திகள்" in q_tamil
    assert "இதுல முதல் செய்தியை இன்னும் விரிவாக சொல்லு." in q_tamil


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "prompt",
    [
        "இன்றைய AI செய்திகள் என்ன?",
        "இணையத்தில் தேடு: தமிழ்நாடு வானிலை",
        "latest AI technology news sollu",
        "search pannu latest AI news",
    ],
)
async def test_tamil_and_tanglish_search_queries_clean(make_test_app, prompt: str) -> None:
    """Tamil and Tanglish live search prompts trigger Tavily without gluing prior assistant greetings."""
    sent_queries: list[str] = []

    def tavily_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        sent_queries.append(body["query"])
        return httpx.Response(
            200,
            json={
                "results": [
                    {
                        "title": "BBC Tamil",
                        "url": "https://www.bbc.com/tamil",
                        "content": "Latest update from Tamil news desk.",
                        "published_date": "2026-12-27",
                    }
                ]
            },
        )

    def gemini_handler(kwargs: dict[str, Any]):
        turn_count = len(kwargs["contents"])

        async def gen():
            if turn_count == 1:
                yield make_chunk("Vanakkam! I'm Z Chatbot. How can I help you?", finish_reason="STOP")
            else:
                yield make_chunk("Here are the latest updates [1].", finish_reason="STOP")

        return gen()

    app, client = make_test_app(
        tavily_handler=tavily_handler,
        llm_provider="gemini",
        llm_base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        llm_default_model="gemini-3.5-flash-lite",
        llm_available_models="gemini-3.5-flash-lite",
        feature_web_search=True,
        web_search_provider="tavily",
        web_search_api_key="tvly-test-secret-key",
    )
    app.state.genai_client_factory = lambda _k, _t: FakeGenAIClient(gemini_handler)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        r1 = await api.post("/api/chat/stream", json={"content": "vanakkam"}, headers=headers)
        conv_id = next(d for n, d in parse_sse_events(r1.text) if n == "meta")["conversation"]["id"]

        r2 = await api.post(
            "/api/chat/stream",
            json={"conversation_id": conv_id, "content": prompt},
            headers=headers,
        )
        assert r2.status_code == 200
        events2 = parse_sse_events(r2.text)
        grounded = next(d for n, d in events2 if n == "search_status" and d["status"] == "grounded")
        assert sent_queries == [prompt]
        assert grounded["queries"] == [prompt]
        assert "Vanakkam" not in sent_queries[0]
        assert "Z Chatbot" not in sent_queries[0]

    await client.aclose()


@pytest.mark.asyncio
async def test_news_authority_ranking_topic_fallback_and_low_score_rejection() -> None:
    """Prefers authoritative sources for news, falls back if topic=news returns 400, and rejects low-score noise."""
    payloads: list[dict[str, Any]] = []
    mode = "rank"

    def tavily_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        payloads.append(body)
        if mode == "fallback" and "topic" in body:
            return httpx.Response(400, json={"detail": "unsupported topic"})
        if mode == "low_score":
            return httpx.Response(
                200,
                json={
                    "results": [
                        {
                            "title": "Unrelated Cooking Recipe",
                            "url": "https://example.com/pasta",
                            "content": "Boil water for pasta.",
                            "score": 0.05,
                        }
                    ]
                },
            )
        return httpx.Response(
            200,
            json={
                "results": [
                    {
                        "title": "Random Blog Post",
                        "url": "https://random-blog.example.com/ai-rumor",
                        "content": "Unverified rumor.",
                        "published_date": "not-a-date",
                        "score": 0.78,
                    },
                    {
                        "title": "Reuters AI Briefing",
                        "url": "https://www.reuters.com/technology/ai-briefing/",
                        "content": "Confirmed enterprise AI release.",
                        "published_date": "Mon, 28 Dec 2026 10:00:00 GMT",
                        "score": 0.72,
                    },
                ]
            },
        )

    from app.config import Settings
    from app.services.web_search_service import TavilySearchService

    cfg = Settings(
        _env_file=None,
        supabase_url="https://mock.supabase.co",
        supabase_anon_key="mock-anon-key",
        feature_web_search=True,
        web_search_provider="tavily",
        web_search_api_key="tvly-test-secret-key",
    )
    client = httpx.AsyncClient(transport=httpx.MockTransport(tavily_handler))
    service = TavilySearchService(settings=cfg, http_client=client)

    # 1. Authoritative source (reuters.com) beats slightly higher-scoring random blog for news
    res = await service.search("latest AI news")
    assert res.ok is True
    assert res.sources[0]["domain"] == "www.reuters.com" or "reuters.com" in res.sources[0]["domain"]
    assert res.sources[0]["published_date"] == "2026-12-28"
    assert "published_date" not in res.sources[1]

    # 2. HTTP 400 on topic="news" retries cleanly once without topic
    payloads.clear()
    mode = "fallback"
    res2 = await service.search("latest AI news")
    assert res2.ok is True
    assert len(payloads) == 2
    assert payloads[0].get("topic") == "news"
    assert "topic" not in payloads[1]

    # 3. Low relevance scores across all results are rejected gracefully
    mode = "low_score"
    res3 = await service.search("latest AI news")
    assert res3.ok is False
    assert res3.status == "unavailable"
    assert res3.sources == ()
    assert "insufficient or unrelated" in (res3.error_message or "").lower()

    await client.aclose()
