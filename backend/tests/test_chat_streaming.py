from __future__ import annotations

import asyncio
import json

import httpx
import pytest

from tests.conftest import USER_A_ID, make_jwt, sse_bytes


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
