from __future__ import annotations

import asyncio
import inspect
import json
import socket
import time
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
import uvicorn

from app.auth.dependencies import AuthenticatedUser
from app.config import Settings
from app.db.supabase_client import SupabaseUserDB
from app.main import create_app
from app.middleware.rate_limit import rate_limiter
from app.schemas.models import ChatStreamRequest
from app.services import chat_service as chat_service_module
from app.services.chat_service import ChatService, active_streams
from app.services.llm_service import LLMService
from tests.conftest import (
    TEST_JWT_SECRET,
    USER_A_ID,
    USER_B_ID,
    InMemorySupabaseStore,
    make_jwt,
    sse_bytes,
)


@pytest.fixture(autouse=True)
def _reset_active_streams():
    """Keep singleton stream registry and idempotency cache isolated per test."""
    active_streams._entries.clear()
    active_streams._preparing_conversations.clear()
    active_streams._pending_conversations.clear()
    active_streams._idempotency.clear()
    yield
    active_streams._entries.clear()
    active_streams._preparing_conversations.clear()
    active_streams._pending_conversations.clear()
    active_streams._idempotency.clear()


class _PostgrestSupabaseStore(InMemorySupabaseStore):
    """Extends InMemorySupabaseStore with PostgREST order/limit/metadata.cs query semantics."""

    def __init__(self) -> None:
        super().__init__()
        self.message_get_params: list[dict[str, list[str]]] = []

    def _handle_messages(
        self, uid: str, method: str, params: dict[str, list[str]], body: Any
    ) -> httpx.Response:
        if method == "GET":
            self.message_get_params.append({k: list(v) for k, v in params.items()})
        resp = super()._handle_messages(uid, method, params, body)
        if method != "GET" or resp.status_code != 200:
            return resp

        rows = json.loads(resp.content.decode("utf-8"))
        meta_filter = params.get("metadata", [None])[0]
        if meta_filter and meta_filter.startswith("cs."):
            expected = json.loads(meta_filter[3:])
            rows = [
                r
                for r in rows
                if isinstance(r.get("metadata"), dict)
                and all(r["metadata"].get(k) == v for k, v in expected.items())
            ]

        order = params.get("order", [None])[0]
        if order == "created_at.desc":
            rows.sort(key=lambda m: m["created_at"], reverse=True)
        elif order == "created_at.asc":
            rows.sort(key=lambda m: m["created_at"])

        limit_raw = params.get("limit", [None])[0]
        if limit_raw and limit_raw.isdigit():
            rows = rows[: int(limit_raw)]
        return httpx.Response(200, json=rows)


def _make_postgrest_test_app(
    *,
    llm_handler: Callable[[httpx.Request], Any] | None = None,
    tavily_handler: Callable[[httpx.Request], Any] | None = None,
    store: _PostgrestSupabaseStore | None = None,
    **setting_overrides: Any,
):
    rate_limiter.reset()
    pg_store = store or _PostgrestSupabaseStore()
    defaults: dict[str, Any] = {
        "supabase_url": "https://mock.supabase.co",
        "supabase_anon_key": "mock-anon-key",
        "supabase_jwt_secret": TEST_JWT_SECRET,
        "supabase_service_role_key": "super-secret-service-role-should-never-leak",
        "llm_provider": "openai",
        "llm_base_url": "https://mock-llm.local/v1",
        "llm_api_key": "sk-test-secret-llm-key-12345",
        "llm_default_model": "gpt-4o-mini",
        "llm_available_models": "gpt-4o-mini,gpt-4o",
        "llm_max_retries": 2,
        "llm_retry_base_delay_seconds": 0.01,
        "rate_limit_chat_per_minute": 60,
    }
    defaults.update(setting_overrides)
    cfg = Settings(_env_file=None, **defaults)

    def default_llm_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=sse_bytes(["Hello ", "from ", "Z Chatbot!"]),
        )

    handler = llm_handler or default_llm_handler

    async def router_transport(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url.startswith("https://mock.supabase.co/rest/v1/"):
            return pg_store.handle_rest(request)
        if url.startswith("https://mock.supabase.co/storage/v1/"):
            return pg_store.handle_storage(request)
        if url.startswith("https://api.tavily.com/search"):
            if tavily_handler is not None:
                res = tavily_handler(request)
                return await res if inspect.isawaitable(res) else res
            return httpx.Response(401, json={"detail": {"error": "No Tavily mock handler."}})
        if "/chat/completions" in url:
            res = handler(request)
            return await res if inspect.isawaitable(res) else res
        return httpx.Response(404, json={"error": "Unexpected test URL"})

    client = httpx.AsyncClient(transport=httpx.MockTransport(router_transport))
    app = create_app(settings=cfg, http_client=client)
    return app, client, pg_store


@asynccontextmanager
async def _running_server(app) -> AsyncIterator[str]:
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    sock.listen(16)
    port = sock.getsockname()[1]

    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error")
    server = uvicorn.Server(config)
    server_task = asyncio.create_task(server.serve(sockets=[sock]))
    while not server.started:
        await asyncio.sleep(0.01)

    try:
        yield f"http://127.0.0.1:{port}"
    finally:
        server.should_exit = True
        await server_task
        sock.close()


def _make_gemini_chunk(text: str = "", *, finish_reason: str | None = None) -> Any:
    parts = [SimpleNamespace(text=text, thought=False)] if text else []
    cand = SimpleNamespace(
        content=SimpleNamespace(parts=parts),
        grounding_metadata=None,
        finish_reason=finish_reason,
    )
    return SimpleNamespace(candidates=[cand])


class _RecordingGenAIClient:
    def __init__(self, stream_factory: Callable[[dict[str, Any]], Any]) -> None:
        self.calls: list[dict[str, Any]] = []

        async def _generate_content_stream(**kwargs: Any):
            self.calls.append(kwargs)
            res = stream_factory(kwargs)
            return await res if inspect.isawaitable(res) else res

        self.aio = SimpleNamespace(
            models=SimpleNamespace(generate_content_stream=_generate_content_stream)
        )


def parse_sse_events(raw_text: str) -> list[tuple[str, dict]]:
    events: list[tuple[str, dict]] = []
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


@pytest.mark.asyncio
async def test_multi_turn_streaming_and_regenerate(make_test_app) -> None:
    """F2 + F3: Multi-turn follow-up sends prior turns; regenerate replaces last assistant turn."""
    captured_payloads: list[dict] = []
    call_counter = 0

    def llm_handler(request: httpx.Request) -> httpx.Response:
        nonlocal call_counter
        call_counter += 1
        payload = json.loads(request.content.decode("utf-8"))
        captured_payloads.append(payload)
        if call_counter == 1:
            chunks = ["Python uses ", "Timsort."]
        elif call_counter == 2:
            chunks = ["Its worst-case ", "time is O(n log n)."]
        else:
            chunks = ["Regenerated: ", "O(n log n) worst-case."]
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=sse_bytes(chunks),
        )

    app, client = make_test_app(llm_handler=llm_handler)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        # Turn 1
        r1 = await api.post(
            "/api/chat/stream",
            json={"content": "What algorithm does Python sort use?"},
            headers=headers,
        )
        assert r1.status_code == 200
        events1 = parse_sse_events(r1.text)
        meta1 = next(data for name, data in events1 if name == "meta")
        conv_id = meta1["conversation"]["id"]
        done1 = next(data for name, data in events1 if name == "done")
        assert done1["status"] == "completed"
        assert done1["message"]["content"] == "Python uses Timsort."

        # Turn 2 follow-up
        r2 = await api.post(
            "/api/chat/stream",
            json={"conversation_id": conv_id, "content": "What is its worst-case complexity?"},
            headers=headers,
        )
        assert r2.status_code == 200
        events2 = parse_sse_events(r2.text)
        done2 = next(data for name, data in events2 if name == "done")
        assert done2["message"]["content"] == "Its worst-case time is O(n log n)."

        # Verify turn 2 included turn 1 user + assistant messages in order
        msgs_sent_turn2 = captured_payloads[1]["messages"]
        roles_and_text = [(m["role"], m["content"]) for m in msgs_sent_turn2]
        assert roles_and_text[0][0] == "system"
        assert roles_and_text[1:] == [
            ("user", "What algorithm does Python sort use?"),
            ("assistant", "Python uses Timsort."),
            ("user", "What is its worst-case complexity?"),
        ]

        # Regenerate turn 2
        r3 = await api.post(
            "/api/chat/stream",
            json={"conversation_id": conv_id, "regenerate": True},
            headers=headers,
        )
        assert r3.status_code == 200
        events3 = parse_sse_events(r3.text)
        done3 = next(data for name, data in events3 if name == "done")
        assert done3["message"]["content"] == "Regenerated: O(n log n) worst-case."

        # History in DB has 2 user + 2 assistant messages (no stale duplicate)
        detail = await api.get(f"/api/conversations/{conv_id}", headers=headers)
        msgs = detail.json()["messages"]
        assert [(m["role"], m["content"]) for m in msgs] == [
            ("user", "What algorithm does Python sort use?"),
            ("assistant", "Python uses Timsort."),
            ("user", "What is its worst-case complexity?"),
            ("assistant", "Regenerated: O(n log n) worst-case."),
        ]

    await client.aclose()


@pytest.mark.asyncio
async def test_stop_generation_preserves_partial_text(make_test_app) -> None:
    """F3: Stop ends generation early and persists partial streamed text with status='stopped'."""
    import socket
    import uvicorn

    class SlowChunkStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b'data: {"choices":[{"delta":{"content":"First part "},"finish_reason":null}]}\n\n'
            await asyncio.sleep(0.05)
            yield b'data: {"choices":[{"delta":{"content":"Second part "},"finish_reason":null}]}\n\n'
            await asyncio.sleep(3.0)
            yield b'data: {"choices":[{"delta":{"content":"Never reached"},"finish_reason":"stop"}]}\n\n'
            yield b"data: [DONE]\n\n"

    def slow_llm_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            stream=SlowChunkStream(),
        )

    app, client = make_test_app(llm_handler=slow_llm_handler)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    sock.listen(16)
    port = sock.getsockname()[1]

    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error")
    server = uvicorn.Server(config)
    server_task = asyncio.create_task(server.serve(sockets=[sock]))
    while not server.started:
        await asyncio.sleep(0.02)

    try:
        async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}", timeout=10.0) as api:
            conv_id = None
            assistant_id = None
            stopped_confirmed = False

            async with api.stream(
                "POST",
                "/api/chat/stream",
                json={"content": "Tell me a long story"},
                headers=headers,
            ) as resp:
                assert resp.status_code == 200
                current_event = ""
                async for line in resp.aiter_lines():
                    if line.startswith("event:"):
                        current_event = line[6:].strip()
                    elif line.startswith("data:") and current_event == "meta":
                        meta = json.loads(line[5:].strip())
                        conv_id = meta["conversation"]["id"]
                        assistant_id = meta["assistant_message"]["id"]
                    elif line.startswith("data:") and current_event == "delta":
                        delta = json.loads(line[5:].strip())
                        if "First part" in delta["text"]:
                            stop_res = await api.post(
                                "/api/chat/stop",
                                json={"conversation_id": conv_id, "message_id": assistant_id},
                                headers=headers,
                            )
                            assert stop_res.status_code == 200
                            assert stop_res.json()["status"] == "stopped"
                            assert "First part" in stop_res.json()["content"]
                            stopped_confirmed = True
                            break

            assert stopped_confirmed is True

            # Verify persisted state in DB after stop
            detail = await api.get(f"/api/conversations/{conv_id}", headers=headers)
            assert detail.status_code == 200
            assistant_msg = detail.json()["messages"][-1]
            assert assistant_msg["status"] == "stopped"
            assert "First part" in assistant_msg["content"]
            assert "Never reached" not in assistant_msg["content"]
    finally:
        server.should_exit = True
        await server_task
        sock.close()
        await client.aclose()


async def _iter_sse_frames(resp: httpx.Response) -> AsyncIterator[str]:
    """Yield raw SSE frames (terminated by blank line) as they arrive over the wire."""
    buffer = ""
    async for raw in resp.aiter_raw():
        buffer += raw.decode("utf-8")
        while "\n\n" in buffer:
            frame, buffer = buffer.split("\n\n", 1)
            yield frame
    if buffer:
        yield buffer


@pytest.mark.asyncio
async def test_post_chat_non_streaming_returns_complete_turn_preserves_history_multilingual_and_auth() -> None:
    """Normal POST /api/chat returns {conversation, user_message, assistant_message}, enforces auth/RLS, and avoids duplicates."""
    captured_payloads: list[dict[str, Any]] = []
    fail_next = False
    turn_idx = 0

    def llm_handler(request: httpx.Request) -> httpx.Response:
        nonlocal turn_idx
        payload = json.loads(request.content.decode("utf-8"))
        captured_payloads.append(payload)
        if fail_next:
            return httpx.Response(400, json={"error": {"message": "Bad prompt payload"}})
        turn_idx += 1
        replies = {
            1: ["Decorators wrap ", "functions cleanly."],
            2: ["Decorator oru ", "function wrapper maadhiri work aagum."],
            3: ["Regenerated: ", "Decorator wraps another function."],
        }
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=sse_bytes(replies[turn_idx]),
        )

    app, client, pg_store = _make_postgrest_test_app(llm_handler=llm_handler)
    headers_a = {"Authorization": f"Bearer {make_jwt(USER_A_ID, 'alice@example.com')}"}
    headers_b = {"Authorization": f"Bearer {make_jwt(USER_B_ID, 'bob@example.com')}"}

    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
            # Auth & input validation checks
            assert (await api.post("/api/chat", json={"content": "Hi"})).status_code == 401
            assert (
                await api.post("/api/chat", json={"content": "Hi"}, headers={"Authorization": "Bearer bad.jwt"})
            ).status_code == 401
            assert (
                await api.post(
                    "/api/chat",
                    json={"content": "Hi"},
                    headers={"Authorization": f"Bearer {make_jwt(USER_A_ID, exp_offset=-60)}"},
                )
            ).status_code == 401
            assert (await api.post("/api/chat", json={"content": "   "}, headers=headers_a)).status_code == 422

            # Turn 1: new conversation
            r1 = await api.post("/api/chat", json={"content": "Explain decorators in Python."}, headers=headers_a)
            assert r1.status_code == 200
            body1 = r1.json()
            assert set(body1.keys()) == {"conversation", "user_message", "assistant_message"}
            conv_id = body1["conversation"]["id"]
            assert body1["user_message"]["role"] == "user"
            assert body1["user_message"]["content"] == "Explain decorators in Python."
            assert body1["user_message"]["status"] == "completed"
            assert body1["assistant_message"]["role"] == "assistant"
            assert body1["assistant_message"]["content"] == "Decorators wrap functions cleanly."
            assert body1["assistant_message"]["status"] == "completed"
            assert body1["conversation"]["id"] == body1["user_message"]["conversation_id"]
            assert body1["conversation"]["id"] == body1["assistant_message"]["conversation_id"]

            # RLS: User B cannot post into User A's conversation
            r_rls = await api.post(
                "/api/chat",
                json={"conversation_id": conv_id, "content": "Cross-user probe"},
                headers=headers_b,
            )
            assert r_rls.status_code == 404

            # Turn 2: multilingual Tanglish follow-up preserves prior history and raw user text
            r2 = await api.post(
                "/api/chat",
                json={"conversation_id": conv_id, "content": "Idhe concept ippo Tamil la sollu."},
                headers=headers_a,
            )
            assert r2.status_code == 200
            body2 = r2.json()
            assert body2["conversation"]["id"] == conv_id
            assert body2["assistant_message"]["status"] == "completed"
            assert body2["assistant_message"]["content"] == "Decorator oru function wrapper maadhiri work aagum."

            msgs_turn2 = captured_payloads[1]["messages"]
            assert msgs_turn2[0]["role"] == "system"
            assert "tamil" in msgs_turn2[0]["content"].lower()
            assert [(m["role"], m["content"]) for m in msgs_turn2[1:]] == [
                ("user", "Explain decorators in Python."),
                ("assistant", "Decorators wrap functions cleanly."),
                ("user", "Idhe concept ippo Tamil la sollu."),
            ]

            # Turn 3: regenerate via POST /api/chat replaces last assistant message without duplicating user prompt
            r3 = await api.post(
                "/api/chat",
                json={"conversation_id": conv_id, "regenerate": True},
                headers=headers_a,
            )
            assert r3.status_code == 200
            body3 = r3.json()
            assert body3["user_message"] is None
            assert body3["assistant_message"]["content"] == "Regenerated: Decorator wraps another function."

            detail = await api.get(f"/api/conversations/{conv_id}", headers=headers_a)
            assert detail.status_code == 200
            assert [(m["role"], m["content"]) for m in detail.json()["messages"]] == [
                ("user", "Explain decorators in Python."),
                ("assistant", "Decorators wrap functions cleanly."),
                ("user", "Idhe concept ippo Tamil la sollu."),
                ("assistant", "Regenerated: Decorator wraps another function."),
            ]
            assert len(pg_store.conversations) == 1

            # Non-streaming error propagation surfaces JSON error and marks assistant row status='error'
            fail_next = True
            r_err = await api.post(
                "/api/chat",
                json={"conversation_id": conv_id, "content": "Trigger upstream error"},
                headers=headers_a,
            )
            assert r_err.status_code == 400
            assert r_err.json()["error"]["code"] == "llm_request_error"
            detail_after_err = await api.get(f"/api/conversations/{conv_id}", headers=headers_a)
            assert detail_after_err.json()["messages"][-1]["status"] == "error"
    finally:
        await client.aclose()


@pytest.mark.asyncio
async def test_post_chat_preserves_custom_english_system_prompt_on_gemini() -> None:
    """Custom English system_prompt on Gemini is untouched for English turns while Tanglish still adds guidance."""
    def _gemini_stream(_kwargs: dict[str, Any]):
        async def _gen():
            yield _make_gemini_chunk("Clean Gemini reply.", finish_reason="STOP")

        return _gen()

    gemini_client = _RecordingGenAIClient(_gemini_stream)
    app, client, _ = _make_postgrest_test_app(
        llm_provider="gemini",
        llm_base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        llm_default_model="gemini-3.5-flash-lite",
        llm_available_models="gemini-3.5-flash-lite",
        llm_api_key="AQ.test-key",
        feature_web_search=False,
    )
    app.state.genai_client_factory = lambda _k, _t: gemini_client
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
            patch_res = await api.patch(
                "/api/settings",
                json={"system_prompt": "Strict custom English helper."},
                headers=headers,
            )
            assert patch_res.status_code == 200

            r_en = await api.post("/api/chat", json={"content": "Explain closures briefly."}, headers=headers)
            assert r_en.status_code == 200
            assert gemini_client.calls[0]["config"].system_instruction == "Strict custom English helper."

            r_tg = await api.post(
                "/api/chat",
                json={"content": "Enaku closures Tanglish la sollu."},
                headers=headers,
            )
            assert r_tg.status_code == 200
            sys_tg = str(gemini_client.calls[1]["config"].system_instruction)
            assert sys_tg.startswith("Strict custom English helper.")
            assert "tanglish" in sys_tg.lower()
    finally:
        await client.aclose()


@pytest.mark.asyncio
async def test_stream_emits_incremental_chunks_before_completion() -> None:
    """POST /api/chat/stream delivers delta chunks incrementally as upstream yields, before stream completion."""
    release_chunk2 = asyncio.Event()
    release_done = asyncio.Event()

    class GatedChunkStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b'data: {"choices":[{"delta":{"content":"First chunk "},"finish_reason":null}]}\n\n'
            await asyncio.wait_for(release_chunk2.wait(), timeout=5.0)
            yield b'data: {"choices":[{"delta":{"content":"Second chunk."},"finish_reason":null}]}\n\n'
            await asyncio.wait_for(release_done.wait(), timeout=5.0)
            yield b'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n'
            yield b"data: [DONE]\n\n"

    app, client, _ = _make_postgrest_test_app(
        llm_handler=lambda _req: httpx.Response(
            200, headers={"content-type": "text/event-stream"}, stream=GatedChunkStream()
        )
    )
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    try:
        async with _running_server(app) as base_url:
            async with httpx.AsyncClient(base_url=base_url, timeout=10.0) as api:
                async with api.stream(
                    "POST",
                    "/api/chat/stream",
                    json={"content": "Stream incrementally"},
                    headers=headers,
                ) as resp:
                    assert resp.status_code == 200
                    received_deltas: list[str] = []
                    done_payload: dict[str, Any] | None = None
                    current_event = ""

                    async for line in resp.aiter_lines():
                        if line.startswith("event:"):
                            current_event = line[6:].strip()
                        elif line.startswith("data:"):
                            data = json.loads(line[5:].strip())
                            if current_event == "delta":
                                received_deltas.append(data["text"])
                                if len(received_deltas) == 1:
                                    # First delta arrived while chunk 2 and completion are still blocked!
                                    assert data["text"] == "First chunk "
                                    assert not release_chunk2.is_set()
                                    assert done_payload is None
                                    release_chunk2.set()
                                elif len(received_deltas) == 2:
                                    assert data["text"] == "Second chunk."
                                    assert not release_done.is_set()
                                    assert done_payload is None
                                    release_done.set()
                            elif current_event == "done":
                                done_payload = data

                    assert received_deltas == ["First chunk ", "Second chunk."]
                    assert done_payload is not None
                    assert done_payload["status"] == "completed"
                    assert done_payload["message"]["content"] == "First chunk Second chunk."
    finally:
        await client.aclose()


@pytest.mark.asyncio
async def test_stream_suppresses_deprecated_temperature_on_gemini_35_4_and_helium() -> None:
    """gemini-3.5*, gemini-4*, and gemini-helium omit temperature on both Gemini native and OpenAI-compatible paths."""
    # 1. Gemini native SDK path
    def _gemini_stream_factory(_kwargs: dict[str, Any]):
        async def _gen():
            yield _make_gemini_chunk("OK", finish_reason="STOP")

        return _gen()

    gemini_client = _RecordingGenAIClient(_gemini_stream_factory)
    app_g, client_g, _ = _make_postgrest_test_app(
        llm_provider="gemini",
        llm_base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        llm_default_model="gemini-3.5-flash-lite",
        llm_available_models=(
            "gemini-3.5-flash-lite,gemini-3.5-flash,gemini-4-flash,gemini-helium,gemini-2.5-flash"
        ),
        llm_api_key="AQ.test-key",
        llm_gemini_thinking_level="minimal",
        feature_web_search=False,
    )
    app_g.state.genai_client_factory = lambda _k, _t: gemini_client
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app_g), base_url="http://test") as api:
            for suppressed_model in (
                "gemini-3.5-flash-lite",
                "gemini-3.5-flash",
                "gemini-4-flash",
                "gemini-helium",
            ):
                res = await api.post(
                    "/api/chat/stream",
                    json={
                        "content": f"Check temperature for {suppressed_model}",
                        "model_overrides": {"model": suppressed_model, "temperature": 0.9},
                    },
                    headers=headers,
                )
                assert res.status_code == 200
                call_cfg = gemini_client.calls[-1]["config"]
                assert call_cfg.temperature is None
                assert call_cfg.thinking_config is not None

            res_25 = await api.post(
                "/api/chat/stream",
                json={
                    "content": "Check temperature for gemini-2.5-flash",
                    "model_overrides": {"model": "gemini-2.5-flash", "temperature": 0.9},
                },
                headers=headers,
            )
            assert res_25.status_code == 200
            assert gemini_client.calls[-1]["config"].temperature == pytest.approx(0.9)
    finally:
        await client_g.aclose()

    # 2. OpenAI-compatible HTTP payload path (e.g. OpenRouter / proxy)
    oa_payloads: list[dict[str, Any]] = []

    def oa_handler(request: httpx.Request) -> httpx.Response:
        oa_payloads.append(json.loads(request.content.decode("utf-8")))
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=sse_bytes(["OK"]),
        )

    app_oa, client_oa, _ = _make_postgrest_test_app(
        llm_handler=oa_handler,
        llm_provider="openai",
        llm_default_model="gpt-4o-mini",
        llm_available_models="gpt-4o-mini,google/gemini-3.5-flash,gemini-4-pro,gemini-helium,gemini-2.5-flash",
    )

    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app_oa), base_url="http://test") as api:
            for suppressed_model in ("google/gemini-3.5-flash", "gemini-4-pro", "gemini-helium"):
                res = await api.post(
                    "/api/chat/stream",
                    json={
                        "content": f"Payload check {suppressed_model}",
                        "model_overrides": {"model": suppressed_model, "temperature": 0.8},
                    },
                    headers=headers,
                )
                assert res.status_code == 200
                assert "temperature" not in oa_payloads[-1]

            for kept_model in ("gpt-4o-mini", "gemini-2.5-flash"):
                res = await api.post(
                    "/api/chat/stream",
                    json={
                        "content": f"Payload check {kept_model}",
                        "model_overrides": {"model": kept_model, "temperature": 0.8},
                    },
                    headers=headers,
                )
                assert res.status_code == 200
                assert oa_payloads[-1]["temperature"] == pytest.approx(0.8)
    finally:
        await client_oa.aclose()


@pytest.mark.asyncio
async def test_stream_emits_keepalive_during_stalled_pre_llm_and_llm_waits(monkeypatch) -> None:
    """SSE stream emits ': keep-alive\\n\\n' during stalled pre-LLM (Tavily & image gen) and LLM waits."""
    monkeypatch.setattr(chat_service_module, "STREAM_KEEPALIVE_INTERVAL_SECONDS", 0.02)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    # Scenario A: Pre-LLM Tavily search stall + LLM read stall
    allow_search = asyncio.Event()
    allow_llm = asyncio.Event()

    async def slow_tavily(_request: httpx.Request) -> httpx.Response:
        await asyncio.wait_for(allow_search.wait(), timeout=5.0)
        return httpx.Response(
            200,
            json={
                "results": [
                    {
                        "title": "Market Update",
                        "url": "https://example.com/btc",
                        "content": "Bitcoin is trading steadily today.",
                    }
                ]
            },
        )

    class SlowLLMStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b'data: {"choices":[{"delta":{"content":"Grounded "},"finish_reason":null}]}\n\n'
            await asyncio.wait_for(allow_llm.wait(), timeout=5.0)
            yield b'data: {"choices":[{"delta":{"content":"answer."},"finish_reason":"stop"}]}\n\n'
            yield b"data: [DONE]\n\n"

    app, client, _ = _make_postgrest_test_app(
        llm_handler=lambda _req: httpx.Response(
            200, headers={"content-type": "text/event-stream"}, stream=SlowLLMStream()
        ),
        tavily_handler=slow_tavily,
        feature_web_search=True,
        web_search_provider="tavily",
        web_search_api_key="tvly-test-key",
    )

    try:
        async with _running_server(app) as base_url:
            async with httpx.AsyncClient(base_url=base_url, timeout=10.0) as api:
                async with api.stream(
                    "POST",
                    "/api/chat/stream",
                    json={"content": "What is Bitcoin price today?"},
                    headers=headers,
                ) as resp:
                    assert resp.status_code == 200
                    frames: list[str] = []
                    saw_pre_llm_keepalive = False
                    saw_llm_keepalive = False
                    saw_grounded = False
                    saw_done = False

                    async for frame in _iter_sse_frames(resp):
                        frames.append(frame)
                        if frame == ": keep-alive":
                            if not saw_grounded:
                                saw_pre_llm_keepalive = True
                                allow_search.set()
                            elif not saw_done:
                                saw_llm_keepalive = True
                                allow_llm.set()
                        elif "event: search_status" in frame and '"grounded"' in frame:
                            saw_grounded = True
                        elif "event: done" in frame:
                            saw_done = True

                    assert saw_pre_llm_keepalive is True
                    assert saw_llm_keepalive is True
                    assert saw_done is True
                    raw_stream = "\n\n".join(frames) + "\n\n"
                    assert ": keep-alive\n\n" in raw_stream
                    assert "Grounded answer." in raw_stream
    finally:
        await client.aclose()

    # Scenario B: Pre-LLM image generation stall
    allow_image = asyncio.Event()
    valid_png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64

    class SlowImageGenAIClient:
        def __init__(self) -> None:
            async def _generate_content(**_kwargs: Any):
                await asyncio.wait_for(allow_image.wait(), timeout=5.0)
                part = SimpleNamespace(
                    text=None,
                    thought=False,
                    inline_data=SimpleNamespace(data=valid_png, mime_type="image/png"),
                )
                return SimpleNamespace(candidates=[SimpleNamespace(content=SimpleNamespace(parts=[part]))])

            self.aio = SimpleNamespace(models=SimpleNamespace(generate_content=_generate_content))

    app_img, client_img, _ = _make_postgrest_test_app(
        feature_image_generation=True,
        image_provider="gemini",
        image_model="gemini-2.5-flash-image",
        llm_provider="gemini",
        llm_api_key="AQ.test-key",
    )
    app_img.state.genai_client_factory = lambda _k, _t: SlowImageGenAIClient()

    try:
        async with _running_server(app_img) as base_url:
            async with httpx.AsyncClient(base_url=base_url, timeout=10.0) as api:
                async with api.stream(
                    "POST",
                    "/api/chat/stream",
                    json={"content": "Generate an image of a glass prism"},
                    headers=headers,
                ) as resp:
                    assert resp.status_code == 200
                    saw_img_keepalive = False
                    saw_img_done = False

                    async for frame in _iter_sse_frames(resp):
                        if frame == ": keep-alive" and not saw_img_done:
                            saw_img_keepalive = True
                            allow_image.set()
                        elif "event: done" in frame:
                            saw_img_done = True

                    assert saw_img_keepalive is True
                    assert saw_img_done is True
    finally:
        await client_img.aclose()


@pytest.mark.asyncio
async def test_client_message_id_inflight_409_completed_replay_and_db_fallback() -> None:
    """client_message_id returns 409 while in-flight, replays on completed, and falls back cleanly to DB."""
    llm_calls = 0
    entered_llm = asyncio.Event()
    allow_finish = asyncio.Event()

    class PausedStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            entered_llm.set()
            await asyncio.wait_for(allow_finish.wait(), timeout=5.0)
            yield b'data: {"choices":[{"delta":{"content":"Idempotent reply."},"finish_reason":"stop"}]}\n\n'
            yield b"data: [DONE]\n\n"

    def llm_handler(_request: httpx.Request) -> httpx.Response:
        nonlocal llm_calls
        llm_calls += 1
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=PausedStream())

    app, client, pg_store = _make_postgrest_test_app(llm_handler=llm_handler)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    try:
        async with _running_server(app) as base_url:
            async with httpx.AsyncClient(base_url=base_url, timeout=10.0) as api:
                async def _run_first() -> httpx.Response:
                    return await api.post(
                        "/api/chat/stream",
                        json={"content": "Hello idempotency", "client_message_id": "idem-100"},
                        headers=headers,
                    )

                first_task = asyncio.create_task(_run_first())
                await asyncio.wait_for(entered_llm.wait(), timeout=5.0)

                # Concurrent duplicate in-flight requests fail fast with 409 duplicate_request
                dup_stream = await api.post(
                    "/api/chat/stream",
                    json={"content": "Hello idempotency", "client_message_id": "idem-100"},
                    headers=headers,
                )
                assert dup_stream.status_code == 409
                assert dup_stream.json()["error"]["code"] == "duplicate_request"

                dup_sync = await api.post(
                    "/api/chat",
                    json={"content": "Hello idempotency", "client_message_id": "idem-100"},
                    headers=headers,
                )
                assert dup_sync.status_code == 409
                assert dup_sync.json()["error"]["code"] == "duplicate_request"

                allow_finish.set()
                r1 = await first_task
                assert r1.status_code == 200
                events1 = parse_sse_events(r1.text)
                meta1 = next(d for n, d in events1 if n == "meta")
                done1 = next(d for n, d in events1 if n == "done")
                conv_id = meta1["conversation"]["id"]
                user_msg_id = meta1["user_message"]["id"]
                asst_msg_id = meta1["assistant_message"]["id"]
                assert done1["status"] == "completed"
                assert done1["message"]["content"] == "Idempotent reply."
                assert llm_calls == 1

                # In-memory cache replay on both /api/chat/stream and /api/chat
                replay_stream = await api.post(
                    "/api/chat/stream",
                    json={"content": "Hello idempotency", "client_message_id": "idem-100"},
                    headers=headers,
                )
                assert replay_stream.status_code == 200
                r_events = parse_sse_events(replay_stream.text)
                r_meta = next(d for n, d in r_events if n == "meta")
                r_done = next(d for n, d in r_events if n == "done")
                assert r_meta["conversation"]["id"] == conv_id
                assert r_meta["user_message"]["id"] == user_msg_id
                assert r_done["message"]["id"] == asst_msg_id
                assert r_done["message"]["content"] == "Idempotent reply."
                assert llm_calls == 1

                replay_sync = await api.post(
                    "/api/chat",
                    json={"conversation_id": conv_id, "content": "Hello idempotency", "client_message_id": "idem-100"},
                    headers=headers,
                )
                assert replay_sync.status_code == 200
                sync_data = replay_sync.json()
                assert sync_data["conversation"]["id"] == conv_id
                assert sync_data["user_message"]["id"] == user_msg_id
                assert sync_data["assistant_message"]["id"] == asst_msg_id
                assert sync_data["assistant_message"]["content"] == "Idempotent reply."
                assert llm_calls == 1

                # Cross-conversation reuse of same client_message_id returns 409
                other_conv = await api.post("/api/conversations", json={"title": "Other"}, headers=headers)
                assert other_conv.status_code == 201
                wrong_conv = await api.post(
                    "/api/chat/stream",
                    json={
                        "conversation_id": other_conv.json()["id"],
                        "content": "Hello idempotency",
                        "client_message_id": "idem-100",
                    },
                    headers=headers,
                )
                assert wrong_conv.status_code == 409
                assert wrong_conv.json()["error"]["code"] == "duplicate_request"

                # Simulate cold restart (clear in-memory cache) -> DB metadata.client_message_id fallback replays cleanly
                active_streams._idempotency.clear()
                pg_store.message_get_params.clear()
                db_replay = await api.post(
                    "/api/chat/stream",
                    json={"content": "Hello idempotency", "client_message_id": "idem-100"},
                    headers=headers,
                )
                assert db_replay.status_code == 200
                db_events = parse_sse_events(db_replay.text)
                assert next(d for n, d in db_events if n == "done")["message"]["id"] == asst_msg_id
                assert llm_calls == 1
                assert any(
                    q.get("metadata", [""])[0].startswith("cs.") and "idem-100" in q["metadata"][0]
                    for q in pg_store.message_get_params
                )

                detail = await api.get(f"/api/conversations/{conv_id}", headers=headers)
                assert len(detail.json()["messages"]) == 2

                # Blank client_message_id normalizes to None and runs normally
                blank_res = await api.post(
                    "/api/chat",
                    json={"content": "Normal turn", "client_message_id": "   "},
                    headers=headers,
                )
                assert blank_res.status_code == 200
                assert llm_calls == 2

                # Stopped turn with client_message_id also replays cleanly from cache and DB
                entered_llm.clear()
                allow_finish.clear()
                stopped_task = asyncio.create_task(
                    api.post(
                        "/api/chat/stream",
                        json={"content": "Stoppable turn", "client_message_id": "idem-stopped-1"},
                        headers=headers,
                    )
                )
                await asyncio.wait_for(entered_llm.wait(), timeout=5.0)
                stopped_entry = next(
                    (mid, e)
                    for mid, e in active_streams._entries.items()
                    if e.client_message_id == "idem-stopped-1"
                )
                stop_mid, stop_obj = stopped_entry
                stop_resp = await api.post(
                    "/api/chat/stop",
                    json={"conversation_id": stop_obj.conversation_id, "message_id": stop_mid},
                    headers=headers,
                )
                assert stop_resp.status_code == 200
                allow_finish.set()
                await stopped_task
                calls_before_stopped_replay = llm_calls
                active_streams._idempotency.clear()
                stopped_replay = await api.post(
                    "/api/chat",
                    json={"content": "Stoppable turn", "client_message_id": "idem-stopped-1"},
                    headers=headers,
                )
                assert stopped_replay.status_code == 200
                assert stopped_replay.json()["assistant_message"]["id"] == stop_mid
                assert stopped_replay.json()["assistant_message"]["status"] == "stopped"
                assert llm_calls == calls_before_stopped_replay
    finally:
        await client.aclose()


@pytest.mark.asyncio
async def test_client_message_id_error_retry_reuses_conversation_and_user_message() -> None:
    """Retrying a failed client_message_id turn reuses the existing conversation, user message, and assistant row."""
    fail_mode = True
    captured_payloads: list[dict[str, Any]] = []

    def llm_handler(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content.decode("utf-8"))
        captured_payloads.append(payload)
        if fail_mode:
            return httpx.Response(400, json={"error": {"message": "Transient bad request"}})
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=sse_bytes(["Recovered cleanly!"]),
        )

    app, client, _ = _make_postgrest_test_app(llm_handler=llm_handler)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
            # 1. Streaming error followed by retry reuse
            r1 = await api.post(
                "/api/chat/stream",
                json={"content": "Recover after error", "client_message_id": "idem-err-stream"},
                headers=headers,
            )
            assert r1.status_code == 200
            events1 = parse_sse_events(r1.text)
            meta1 = next(d for n, d in events1 if n == "meta")
            err1 = next(d for n, d in events1 if n == "error")
            assert err1["code"] == "llm_request_error"
            conv_id = meta1["conversation"]["id"]
            user_msg_id = meta1["user_message"]["id"]
            asst_msg_id = meta1["assistant_message"]["id"]

            fail_mode = False
            r2 = await api.post(
                "/api/chat/stream",
                json={"content": "Recover after error", "client_message_id": "idem-err-stream"},
                headers=headers,
            )
            assert r2.status_code == 200
            events2 = parse_sse_events(r2.text)
            meta2 = next(d for n, d in events2 if n == "meta")
            done2 = next(d for n, d in events2 if n == "done")
            assert meta2["conversation"]["id"] == conv_id
            assert meta2["user_message"]["id"] == user_msg_id
            assert meta2["assistant_message"]["id"] == asst_msg_id
            assert done2["status"] == "completed"
            assert done2["message"]["content"] == "Recovered cleanly!"

            # Retry prompt history has only 1 user turn (no duplicate user message, no error assistant row)
            assert [(m["role"], m["content"]) for m in captured_payloads[1]["messages"][1:]] == [
                ("user", "Recover after error")
            ]
            detail = await api.get(f"/api/conversations/{conv_id}", headers=headers)
            assert len(detail.json()["messages"]) == 2
            assert detail.json()["messages"][1]["status"] == "completed"

            # 2. Non-streaming POST /api/chat error -> cache eviction -> DB-backed retry reuse
            fail_mode = True
            r_sync_err = await api.post(
                "/api/chat",
                json={"content": "Retry JSON endpoint", "client_message_id": "idem-err-sync"},
                headers=headers,
            )
            assert r_sync_err.status_code == 400
            err_sync_idem = active_streams.get_idempotency(USER_A_ID, "idem-err-sync")
            assert err_sync_idem is not None and err_sync_idem.status == "error"
            assert err_sync_idem.conversation is not None
            assert err_sync_idem.user_message is not None
            assert err_sync_idem.assistant_message is not None
            err_conv_id = err_sync_idem.conversation["id"]
            err_user_id = err_sync_idem.user_message["id"]
            err_asst_id = err_sync_idem.assistant_message["id"]

            active_streams._idempotency.clear()
            fail_mode = False
            r_sync_ok = await api.post(
                "/api/chat",
                json={"content": "Retry JSON endpoint", "client_message_id": "idem-err-sync"},
                headers=headers,
            )
            assert r_sync_ok.status_code == 200
            sync_ok = r_sync_ok.json()
            assert sync_ok["conversation"]["id"] == err_conv_id
            assert sync_ok["user_message"]["id"] == err_user_id
            assert sync_ok["assistant_message"]["id"] == err_asst_id
            assert sync_ok["assistant_message"]["status"] == "completed"
            assert sync_ok["assistant_message"]["content"] == "Recovered cleanly!"
            sync_detail = await api.get(f"/api/conversations/{err_conv_id}", headers=headers)
            assert len(sync_detail.json()["messages"]) == 2
    finally:
        await client.aclose()


@pytest.mark.asyncio
async def test_concurrent_active_stream_same_conversation_returns_409() -> None:
    """Concurrent stream/chat on the same active conversation returns 409 stream_in_progress while other chats proceed."""
    conv_a_entered = asyncio.Event()
    conv_a_release = asyncio.Event()

    class SelectivePauseStream(httpx.AsyncByteStream):
        def __init__(self, should_pause: bool) -> None:
            self._should_pause = should_pause

        async def __aiter__(self):
            if self._should_pause:
                conv_a_entered.set()
                await asyncio.wait_for(conv_a_release.wait(), timeout=5.0)
            yield b'data: {"choices":[{"delta":{"content":"Stream finished"},"finish_reason":"stop"}]}\n\n'
            yield b"data: [DONE]\n\n"

    def llm_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        is_conv_a = any("First on A" in m.get("content", "") for m in body["messages"])
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            stream=SelectivePauseStream(is_conv_a),
        )

    app, client, _ = _make_postgrest_test_app(llm_handler=llm_handler)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    try:
        async with _running_server(app) as base_url:
            async with httpx.AsyncClient(base_url=base_url, timeout=10.0) as api:
                conv_a = (await api.post("/api/conversations", json={"title": "Conv A"}, headers=headers)).json()["id"]
                conv_b = (await api.post("/api/conversations", json={"title": "Conv B"}, headers=headers)).json()["id"]

                stream_a_task = asyncio.create_task(
                    api.post(
                        "/api/chat/stream",
                        json={"conversation_id": conv_a, "content": "First on A", "client_message_id": "a-1"},
                        headers=headers,
                    )
                )
                await asyncio.wait_for(conv_a_entered.wait(), timeout=5.0)

                # Same conversation rejected on both /api/chat/stream and /api/chat
                conflict_stream = await api.post(
                    "/api/chat/stream",
                    json={"conversation_id": conv_a, "content": "Concurrent on A", "client_message_id": "a-2"},
                    headers=headers,
                )
                assert conflict_stream.status_code == 409
                assert conflict_stream.json()["error"]["code"] == "stream_in_progress"

                conflict_sync = await api.post(
                    "/api/chat",
                    json={"conversation_id": conv_a, "content": "Concurrent sync on A", "client_message_id": "a-3"},
                    headers=headers,
                )
                assert conflict_sync.status_code == 409
                assert conflict_sync.json()["error"]["code"] == "stream_in_progress"

                # Different conversation proceeds unimpeded
                other_ok = await api.post(
                    "/api/chat/stream",
                    json={"conversation_id": conv_b, "content": "Independent on B"},
                    headers=headers,
                )
                assert other_ok.status_code == 200

                conv_a_release.set()
                res_a = await stream_a_task
                assert res_a.status_code == 200

                # No orphan messages created by rejected concurrent requests
                detail_a = await api.get(f"/api/conversations/{conv_a}", headers=headers)
                assert len(detail_a.json()["messages"]) == 2

                # Follow-up after completion succeeds cleanly
                followup_a = await api.post(
                    "/api/chat/stream",
                    json={"conversation_id": conv_a, "content": "Follow-up on A"},
                    headers=headers,
                )
                assert followup_a.status_code == 200
    finally:
        await client.aclose()


async def _run_stalled_stop_probe(
    app,
    *,
    payload: dict[str, Any],
    headers: dict[str, str],
    trigger_event: str,
    expected_stop_content: str,
    trigger_status: str | None = None,
) -> dict[str, Any]:
    """Start SSE stream, trigger POST /api/chat/stop on `trigger_event`, and assert immediate stop."""
    async with _running_server(app) as base_url:
        async with httpx.AsyncClient(base_url=base_url, timeout=10.0) as api:
            started_at = time.monotonic()
            conv_id = ""
            msg_id = ""
            done_payload: dict[str, Any] | None = None
            async with api.stream("POST", "/api/chat/stream", json=payload, headers=headers) as resp:
                assert resp.status_code == 200
                current_event = ""
                async for line in resp.aiter_lines():
                    if line.startswith("event:"):
                        current_event = line[6:].strip()
                    elif line.startswith("data:"):
                        data = json.loads(line[5:].strip())
                        if current_event == "meta":
                            conv_id = data["conversation"]["id"]
                            msg_id = data["assistant_message"]["id"]
                        if current_event == trigger_event and (
                            trigger_status is None or data.get("status") == trigger_status
                        ):
                            stop_res = await api.post(
                                "/api/chat/stop",
                                json={"conversation_id": conv_id, "message_id": msg_id},
                                headers=headers,
                            )
                            assert stop_res.status_code == 200
                            assert stop_res.json()["status"] == "stopped"
                            assert stop_res.json()["content"] == expected_stop_content
                        elif current_event == "done":
                            assert data["status"] == "stopped"
                            done_payload = data
            assert done_payload is not None
            assert time.monotonic() - started_at < 2.0
            detail = await api.get(f"/api/conversations/{conv_id}", headers=headers)
            assert detail.status_code == 200
            assert detail.json()["messages"][-1]["status"] == "stopped"
            return done_payload


@pytest.mark.asyncio
async def test_stop_races_stalled_stream_reads_cleanly_openai_and_gemini() -> None:
    """POST /api/chat/stop interrupts stalled stream reads and handshakes immediately across OpenAI, Gemini, and Tavily."""
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    # 1. OpenAI-compatible mid-stream stalled read
    oa_stream_closed = False

    class StalledOpenAIStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            nonlocal oa_stream_closed
            try:
                yield b'data: {"choices":[{"delta":{"content":"OpenAI part 1 "},"finish_reason":null}]}\n\n'
                await asyncio.sleep(30.0)
                yield b'data: {"choices":[{"delta":{"content":"Never reached"},"finish_reason":"stop"}]}\n\n'
            finally:
                oa_stream_closed = True

    app_oa, client_oa, _ = _make_postgrest_test_app(
        llm_handler=lambda _req: httpx.Response(
            200, headers={"content-type": "text/event-stream"}, stream=StalledOpenAIStream()
        )
    )
    try:
        await _run_stalled_stop_probe(
            app_oa,
            payload={"content": "Stall OpenAI"},
            headers=headers,
            trigger_event="delta",
            expected_stop_content="OpenAI part 1 ",
        )
        assert oa_stream_closed is True
    finally:
        await client_oa.aclose()

    # 2. OpenAI-compatible stalled handshake (__aenter__)
    async def stalled_handshake_handler(_request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(30.0)
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=sse_bytes(["Late"]))

    app_hs, client_hs, _ = _make_postgrest_test_app(llm_handler=stalled_handshake_handler)
    try:
        await _run_stalled_stop_probe(
            app_hs,
            payload={"content": "Stall handshake"},
            headers=headers,
            trigger_event="meta",
            expected_stop_content="",
        )
    finally:
        await client_hs.aclose()

    # 3. Gemini native mid-stream stalled read + stalled handshake
    gemini_aclose_called = False

    def _stalled_gemini_factory(_kwargs: dict[str, Any]):
        async def _gen():
            nonlocal gemini_aclose_called
            try:
                yield _make_gemini_chunk("Gemini part 1 ")
                await asyncio.sleep(30.0)
                yield _make_gemini_chunk("Never reached", finish_reason="STOP")
            finally:
                gemini_aclose_called = True

        return _gen()

    app_g, client_g, _ = _make_postgrest_test_app(
        llm_provider="gemini",
        llm_base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        llm_default_model="gemini-3.5-flash-lite",
        llm_available_models="gemini-3.5-flash-lite",
        llm_api_key="AQ.test-key",
        feature_web_search=False,
    )
    app_g.state.genai_client_factory = lambda _k, _t: _RecordingGenAIClient(_stalled_gemini_factory)
    try:
        await _run_stalled_stop_probe(
            app_g,
            payload={"content": "Stall Gemini"},
            headers=headers,
            trigger_event="delta",
            expected_stop_content="Gemini part 1 ",
        )
        assert gemini_aclose_called is True
    finally:
        await client_g.aclose()

    async def _stalled_gemini_handshake(_kwargs: dict[str, Any]):
        await asyncio.sleep(30.0)
        return _stalled_gemini_factory({})

    app_gh, client_gh, _ = _make_postgrest_test_app(
        llm_provider="gemini",
        llm_base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        llm_default_model="gemini-3.5-flash-lite",
        llm_available_models="gemini-3.5-flash-lite",
        llm_api_key="AQ.test-key",
        feature_web_search=False,
    )
    app_gh.state.genai_client_factory = lambda _k, _t: _RecordingGenAIClient(_stalled_gemini_handshake)
    try:
        await _run_stalled_stop_probe(
            app_gh,
            payload={"content": "Stall Gemini handshake"},
            headers=headers,
            trigger_event="meta",
            expected_stop_content="",
        )
    finally:
        await client_gh.aclose()

    # 4. Pre-LLM Tavily search stall interrupted immediately before LLM runs
    llm_called_after_stop = False

    async def stalled_tavily(_request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(30.0)
        return httpx.Response(200, json={"results": []})

    def unreachable_llm(_request: httpx.Request) -> httpx.Response:
        nonlocal llm_called_after_stop
        llm_called_after_stop = True
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=sse_bytes(["Nope"]))

    app_t, client_t, _ = _make_postgrest_test_app(
        llm_handler=unreachable_llm,
        tavily_handler=stalled_tavily,
        feature_web_search=True,
        web_search_provider="tavily",
        web_search_api_key="tvly-test-key",
    )
    try:
        await _run_stalled_stop_probe(
            app_t,
            payload={"content": "Current Bitcoin price today?"},
            headers=headers,
            trigger_event="search_status",
            trigger_status="searching",
            expected_stop_content="",
        )
        assert llm_called_after_stop is False
    finally:
        await client_t.aclose()


@pytest.mark.asyncio
async def test_atomic_stop_and_cancelled_error_never_revert_completed_message() -> None:
    """Stop races and CancelledError never overwrite a completed message; mid-stream cancel atomically stops & cancels flush."""
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    # (a) POST /api/chat/stop after stream completed never reverts completed -> stopped
    app, client, pg_store = _make_postgrest_test_app()
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
            res = await api.post("/api/chat/stream", json={"content": "Finish fast"}, headers=headers)
            assert res.status_code == 200
            done = next(d for n, d in parse_sse_events(res.text) if n == "done")
            msg = done["message"]
            assert msg["status"] == "completed"

            stop_after = await api.post(
                "/api/chat/stop",
                json={"conversation_id": msg["conversation_id"], "message_id": msg["id"]},
                headers=headers,
            )
            assert stop_after.status_code == 200
            assert stop_after.json()["status"] == "completed"
            assert stop_after.json()["content"] == "Hello from Z Chatbot!"
            assert pg_store.messages[msg["id"]]["status"] == "completed"

            # Stop on an already-errored message also preserves status='error'
            pg_store.messages[msg["id"]]["status"] = "error"
            stop_after_err = await api.post(
                "/api/chat/stop",
                json={"conversation_id": msg["conversation_id"], "message_id": msg["id"]},
                headers=headers,
            )
            assert stop_after_err.status_code == 200
            assert stop_after_err.json()["status"] == "error"
            assert pg_store.messages[msg["id"]]["status"] == "error"
            pg_store.messages[msg["id"]]["status"] = "completed"
    finally:
        await client.aclose()

    # (b) Concurrent stop_generation racing _finalize_success("completed") across finalize_lock
    pg_race = _PostgrestSupabaseStore()
    cfg = Settings(
        _env_file=None,
        supabase_url="https://mock.supabase.co",
        supabase_anon_key="mock-anon",
        supabase_jwt_secret=TEST_JWT_SECRET,
        llm_provider="openai",
        llm_base_url="https://mock-llm.local/v1",
        llm_api_key="sk-test",
        llm_default_model="gpt-4o-mini",
        llm_available_models="gpt-4o-mini",
    )
    user = AuthenticatedUser(id=USER_A_ID, email="alice@example.com", access_token=make_jwt(USER_A_ID))

    def _race_transport(request: httpx.Request) -> httpx.Response:
        if str(request.url).startswith("https://mock.supabase.co/rest/v1/"):
            return pg_race.handle_rest(request)
        if "/chat/completions" in str(request.url):
            return httpx.Response(
                200,
                headers={"content-type": "text/event-stream"},
                content=sse_bytes(["Full completion text"]),
            )
        return httpx.Response(404)

    async with httpx.AsyncClient(transport=httpx.MockTransport(_race_transport)) as hc:
        db = SupabaseUserDB(cfg, hc)
        llm = LLMService(cfg, hc)
        chat = ChatService(cfg, db, llm)

        completing_entered = asyncio.Event()
        allow_complete_write = asyncio.Event()
        orig_update = db.update_message

        async def gated_update(u: AuthenticatedUser, message_id: str, updates: dict[str, Any]) -> dict[str, Any]:
            if updates.get("status") == "completed":
                completing_entered.set()
                await asyncio.wait_for(allow_complete_write.wait(), timeout=5.0)
            return await orig_update(u, message_id, updates)

        db.update_message = gated_update  # type: ignore[method-assign]
        prepared = await chat.prepare_turn(
            user,
            ChatStreamRequest(content="Race completion vs stop", client_message_id="race-complete-1"),
        )
        conv_id = str(prepared["conversation"]["id"])
        msg_id = str(prepared["assistant_message"]["id"])

        async def _consume_all() -> list[tuple[str, Any]]:
            return [ev async for ev in chat._run_turn_events(user, prepared, raise_on_error=False)]

        stream_task = asyncio.create_task(_consume_all())
        await asyncio.wait_for(completing_entered.wait(), timeout=5.0)

        # Call stop_generation while _finalize_success("completed") holds finalize_lock
        stop_task = asyncio.create_task(chat.stop_generation(user, conv_id, msg_id))
        await asyncio.sleep(0.02)
        allow_complete_write.set()

        _, stop_result = await asyncio.gather(stream_task, stop_task)
        assert stop_result["status"] == "completed"
        assert stop_result["content"] == "Full completion text"
        assert pg_race.messages[msg_id]["status"] == "completed"
        idem = active_streams.get_idempotency(USER_A_ID, "race-complete-1")
        assert idem is not None and idem.status == "completed"

        # (c) CancelledError raised after 'done' (already_finalized=True) never reverts completed -> stopped
        prepared2 = await chat.prepare_turn(
            user,
            ChatStreamRequest(content="Cancel after done", client_message_id="cancel-after-done"),
        )
        msg_id2 = str(prepared2["assistant_message"]["id"])
        gen = chat._run_turn_events(user, prepared2, raise_on_error=False)
        async for ev_name, _ in gen:
            if ev_name == "done":
                with pytest.raises(asyncio.CancelledError):
                    await gen.athrow(asyncio.CancelledError())
                break
        assert pg_race.messages[msg_id2]["status"] == "completed"
        idem2 = active_streams.get_idempotency(USER_A_ID, "cancel-after-done")
        assert idem2 is not None and idem2.status == "completed"

    # (d) Mid-stream CancelledError with active flush_task (>600 chars) cancels flush and atomically persists stopped
    pg_cancel = _PostgrestSupabaseStore()
    large_chunk = "X" * 650

    class BigThenStalledStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            payload = json.dumps({"choices": [{"delta": {"content": large_chunk}, "finish_reason": None}]})
            yield f"data: {payload}\n\n".encode("utf-8")
            await asyncio.sleep(30.0)

    def _cancel_transport(request: httpx.Request) -> httpx.Response:
        if str(request.url).startswith("https://mock.supabase.co/rest/v1/"):
            return pg_cancel.handle_rest(request)
        if "/chat/completions" in str(request.url):
            return httpx.Response(
                200, headers={"content-type": "text/event-stream"}, stream=BigThenStalledStream()
            )
        return httpx.Response(404)

    async with httpx.AsyncClient(transport=httpx.MockTransport(_cancel_transport)) as hc:
        db = SupabaseUserDB(cfg, hc)
        llm = LLMService(cfg, hc)
        chat = ChatService(cfg, db, llm)

        flush_started = asyncio.Event()
        flush_cancelled = False
        flush_completed = False
        saw_delta = asyncio.Event()
        orig_update = db.update_message

        async def track_flush_update(u: AuthenticatedUser, message_id: str, updates: dict[str, Any]) -> dict[str, Any]:
            nonlocal flush_cancelled, flush_completed
            if "status" not in updates and updates.get("content") == large_chunk:
                flush_started.set()
                try:
                    await asyncio.sleep(10.0)
                    flush_completed = True
                except asyncio.CancelledError:
                    flush_cancelled = True
                    raise
            return await orig_update(u, message_id, updates)

        db.update_message = track_flush_update  # type: ignore[method-assign]
        prepared3 = await chat.prepare_turn(
            user,
            ChatStreamRequest(content="Cancel mid-stream", client_message_id="cancel-mid-1"),
        )
        msg_id3 = str(prepared3["assistant_message"]["id"])

        async def _consume_mid() -> None:
            async for ev_name, _ in chat._run_turn_events(user, prepared3, raise_on_error=False):
                if ev_name == "delta":
                    saw_delta.set()

        mid_task = asyncio.create_task(_consume_mid())
        await asyncio.wait_for(saw_delta.wait(), timeout=5.0)
        await asyncio.wait_for(flush_started.wait(), timeout=5.0)
        await asyncio.sleep(0.01)

        mid_task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await mid_task

        assert flush_cancelled is True
        assert flush_completed is False
        assert pg_cancel.messages[msg_id3]["status"] == "stopped"
        assert pg_cancel.messages[msg_id3]["content"] == large_chunk
        assert active_streams.get(msg_id3) is None
        idem3 = active_streams.get_idempotency(USER_A_ID, "cancel-mid-1")
        assert idem3 is not None and idem3.status == "stopped"


@pytest.mark.asyncio
async def test_list_messages_keeps_newest_200_chronological_when_over_200_messages() -> None:
    """list_messages queries created_at.desc limit=200 and returns the newest 200 messages in chronological order."""
    pg_store = _PostgrestSupabaseStore()
    conv_id = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
    base_time = datetime(2026, 12, 1, 0, 0, 0, tzinfo=timezone.utc)
    pg_store.conversations[conv_id] = {
        "id": conv_id,
        "user_id": USER_A_ID,
        "title": "Long Thread",
        "created_at": base_time.isoformat(),
        "updated_at": base_time.isoformat(),
    }

    total_messages = 235
    for idx in range(total_messages):
        ts = (base_time + timedelta(seconds=idx)).isoformat()
        mid = f"00000000-0000-0000-0000-{idx:012d}"
        pg_store.messages[mid] = {
            "id": mid,
            "conversation_id": conv_id,
            "user_id": USER_A_ID,
            "role": "user" if idx % 2 == 0 else "assistant",
            "content": f"Msg {idx:03d}",
            "status": "completed",
            "model": None if idx % 2 == 0 else "gpt-4o-mini",
            "metadata": {},
            "created_at": ts,
            "updated_at": ts,
        }

    captured_payloads: list[dict[str, Any]] = []

    def llm_handler(request: httpx.Request) -> httpx.Response:
        captured_payloads.append(json.loads(request.content.decode("utf-8")))
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=sse_bytes(["Reply after 235 turns"]),
        )

    app, client, _ = _make_postgrest_test_app(llm_handler=llm_handler, store=pg_store)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}
    user = AuthenticatedUser(id=USER_A_ID, email="alice@example.com", access_token=make_jwt(USER_A_ID))
    cfg = Settings(
        _env_file=None,
        supabase_url="https://mock.supabase.co",
        supabase_anon_key="mock-anon",
        supabase_jwt_secret=TEST_JWT_SECRET,
    )

    try:
        # Direct SupabaseUserDB.list_messages verification
        db = SupabaseUserDB(cfg, client)
        newest_200 = await db.list_messages(user, conv_id, limit=200)
        assert len(newest_200) == 200
        assert [m["content"] for m in newest_200[:2]] == ["Msg 035", "Msg 036"]
        assert [m["content"] for m in newest_200[-2:]] == ["Msg 233", "Msg 234"]
        assert pg_store.message_get_params[-1]["order"] == ["created_at.desc"]
        assert pg_store.message_get_params[-1]["limit"] == ["200"]

        # End-to-end GET /api/conversations/{id} and POST /api/chat/stream carry newest turns (not Msg 000..199)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
            detail = await api.get(f"/api/conversations/{conv_id}", headers=headers)
            assert detail.status_code == 200
            detail_msgs = detail.json()["messages"]
            assert len(detail_msgs) == 200
            assert detail_msgs[0]["content"] == "Msg 035"
            assert detail_msgs[-1]["content"] == "Msg 234"

            res = await api.post(
                "/api/chat/stream",
                json={"conversation_id": conv_id, "content": "Msg 235 newest prompt"},
                headers=headers,
            )
            assert res.status_code == 200
            llm_msgs = captured_payloads[0]["messages"]
            sent_contents = [m["content"] for m in llm_msgs[1:]]
            assert "Msg 000" not in sent_contents
            assert "Msg 233" in sent_contents
            assert "Msg 234" in sent_contents
            assert sent_contents[-1] == "Msg 235 newest prompt"

        # Defensive client-side slice if an upstream store ignores limit and returns >200 ascending rows
        unbounded_rows = [
            {
                "id": f"row-{i}",
                "conversation_id": conv_id,
                "user_id": USER_A_ID,
                "role": "user",
                "content": f"Asc {i:03d}",
                "status": "completed",
                "model": None,
                "metadata": {},
                "created_at": (base_time + timedelta(seconds=i)).isoformat(),
                "updated_at": (base_time + timedelta(seconds=i)).isoformat(),
            }
            for i in range(215)
        ]

        async with httpx.AsyncClient(
            transport=httpx.MockTransport(lambda _req: httpx.Response(200, json=unbounded_rows))
        ) as raw_hc:
            sliced = await SupabaseUserDB(cfg, raw_hc).list_messages(user, conv_id, limit=200)
            assert len(sliced) == 200
            assert sliced[0]["content"] == "Asc 015"
            assert sliced[-1]["content"] == "Asc 214"
    finally:
        await client.aclose()


@pytest.mark.asyncio
async def test_usable_history_excludes_orphan_empty_and_stale_streaming_and_error_rows() -> None:
    """usable_history drops empty/orphan status='streaming' and status='error' rows while keeping completed & stopped turns."""
    pg_store = _PostgrestSupabaseStore()
    conv_id = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"
    base_time = datetime(2026, 12, 2, 0, 0, 0, tzinfo=timezone.utc)
    pg_store.conversations[conv_id] = {
        "id": conv_id,
        "user_id": USER_A_ID,
        "title": "Orphan Streaming Thread",
        "created_at": base_time.isoformat(),
        "updated_at": base_time.isoformat(),
    }

    seed_rows = [
        ("user", "Question 1", "completed"),
        ("assistant", "Answer 1", "completed"),
        ("user", "Question 2", "completed"),
        ("assistant", "", "streaming"),
        ("assistant", "Stale partial streaming text", "streaming"),
        ("assistant", "Errored partial text", "error"),
        ("assistant", "Partial stopped answer", "stopped"),
    ]
    for idx, (role, content, status) in enumerate(seed_rows):
        ts = (base_time + timedelta(seconds=idx)).isoformat()
        mid = f"10000000-0000-0000-0000-{idx:012d}"
        pg_store.messages[mid] = {
            "id": mid,
            "conversation_id": conv_id,
            "user_id": USER_A_ID,
            "role": role,
            "content": content,
            "status": status,
            "model": None if role == "user" else "gpt-4o-mini",
            "metadata": {},
            "created_at": ts,
            "updated_at": ts,
        }

    captured_payloads: list[dict[str, Any]] = []

    def llm_handler(request: httpx.Request) -> httpx.Response:
        captured_payloads.append(json.loads(request.content.decode("utf-8")))
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=sse_bytes(["Clean follow-up answer"]),
        )

    app, client, _ = _make_postgrest_test_app(llm_handler=llm_handler, store=pg_store)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
            res = await api.post(
                "/api/chat/stream",
                json={"conversation_id": conv_id, "content": "Follow-up Question 3"},
                headers=headers,
            )
            assert res.status_code == 200
            done = next(d for n, d in parse_sse_events(res.text) if n == "done")
            assert done["message"]["content"] == "Clean follow-up answer"

            sent_turns = [(m["role"], m["content"]) for m in captured_payloads[0]["messages"][1:]]
            assert sent_turns == [
                ("user", "Question 1"),
                ("assistant", "Answer 1"),
                ("user", "Question 2"),
                ("assistant", "Partial stopped answer"),
                ("user", "Follow-up Question 3"),
            ]
    finally:
        await client.aclose()
