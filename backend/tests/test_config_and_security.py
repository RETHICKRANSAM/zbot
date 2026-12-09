from __future__ import annotations

import json

import httpx
import pytest

from tests.conftest import USER_A_ID, make_jwt, sse_bytes


@pytest.mark.asyncio
async def test_public_config_hides_all_secrets_and_exposes_flags(make_test_app) -> None:
    """Security + Architecture: Public config exposes models and flags, never API/JWT keys."""
    app, client = make_test_app()
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        res = await api.get("/api/config")
        assert res.status_code == 200
        raw = res.text
        assert "sk-test-secret" not in raw
        assert "super-secret-service-role" not in raw
        assert "test-super-secret-jwt-key" not in raw

        body = res.json()
        assert body["default_provider"] == "openai"
        assert body["default_model"] == "gpt-4o-mini"
        assert body["features"] == {
            "memory": False,
            "documents": False,
            "feedback": False,
            "web_search": False,
            "voice": False,
            "export": False,
        }

    await client.aclose()


@pytest.mark.asyncio
async def test_switching_model_and_provider_via_config_and_settings(make_test_app) -> None:
    """F5: Switching provider/model/temperature/max_tokens/system_prompt needs config/settings only."""
    captured: list[tuple[str, dict]] = []

    def multi_provider_handler(request: httpx.Request) -> httpx.Response:
        captured.append((str(request.url), json.loads(request.content.decode("utf-8"))))
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=sse_bytes(["Configured reply"]),
        )

    providers_json = json.dumps(
        {
            "openai": {
                "label": "OpenAI",
                "base_url": "https://api.openai.local/v1",
                "api_key": "sk-openai-hidden",
                "models": ["gpt-4o-mini", "gpt-4o"],
            },
            "openrouter": {
                "label": "OpenRouter",
                "base_url": "https://openrouter.local/api/v1",
                "api_key": "sk-openrouter-hidden",
                "models": ["anthropic/claude-3.5-sonnet"],
            },
        }
    )
    app, client = make_test_app(
        llm_handler=multi_provider_handler,
        llm_providers_json=providers_json,
    )
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        patch_res = await api.patch(
            "/api/settings",
            json={
                "provider": "openrouter",
                "model": "anthropic/claude-3.5-sonnet",
                "temperature": 0.1,
                "max_tokens": 512,
                "system_prompt": "Answer concisely in bullet points.",
                "theme": "dark",
            },
            headers=headers,
        )
        assert patch_res.status_code == 200
        assert patch_res.json()["provider"] == "openrouter"
        assert patch_res.json()["model"] == "anthropic/claude-3.5-sonnet"
        assert patch_res.json()["theme"] == "dark"

        stream_res = await api.post("/api/chat/stream", json={"content": "Explain REST"}, headers=headers)
        assert stream_res.status_code == 200

        url, payload = captured[0]
        assert url == "https://openrouter.local/api/v1/chat/completions"
        assert payload["model"] == "anthropic/claude-3.5-sonnet"
        assert payload["temperature"] == 0.1
        assert payload["max_tokens"] == 512
        assert payload["messages"][0] == {
            "role": "system",
            "content": "Answer concisely in bullet points.",
        }

    await client.aclose()


@pytest.mark.asyncio
async def test_per_user_rate_limit_enforced(make_test_app) -> None:
    """Security: Chat endpoint enforces per-user rate limits with HTTP 429."""
    app, client = make_test_app(rate_limit_chat_per_minute=2)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        r1 = await api.post("/api/chat/stream", json={"content": "One"}, headers=headers)
        r2 = await api.post("/api/chat/stream", json={"content": "Two"}, headers=headers)
        r3 = await api.post("/api/chat/stream", json={"content": "Three"}, headers=headers)
        assert r1.status_code == 200
        assert r2.status_code == 200
        assert r3.status_code == 429
        assert r3.json()["error"]["code"] == "rate_limit_exceeded"

    await client.aclose()
