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


@pytest.mark.asyncio
async def test_public_config_exposes_non_secret_voice_defaults_and_options(make_test_app) -> None:
    """/api/config exposes non-secret voice defaults and curated options while keeping Settings defaults safe."""
    from app.config import Settings

    isolated = Settings(_env_file=None)
    assert isolated.feature_voice is False
    assert isolated.elevenlabs_tts_model == "eleven_flash_v2_5"
    assert isolated.elevenlabs_voice_id == "Xb7hH8MSUJpSbSDYk0k2"
    assert isolated.elevenlabs_voice_speed_default == pytest.approx(1.0)
    assert isolated.elevenlabs_voice_stability == pytest.approx(0.55)
    assert isolated.elevenlabs_voice_similarity == pytest.approx(0.80)
    assert isolated.elevenlabs_voice_style == pytest.approx(0.10)

    app, client = make_test_app(
        feature_voice=True,
        elevenlabs_api_key="sk_test_should_never_leak_config",
    )
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        res = await api.get("/api/config")
        assert res.status_code == 200
        assert "sk_test_should_never_leak_config" not in res.text
        assert "elevenlabs_api_key" not in res.text

        body = res.json()
        assert body["features"]["voice"] is True
        assert body["default_voice_id"] == "Xb7hH8MSUJpSbSDYk0k2"
        assert body["default_voice_language"] == "auto"
        assert body["default_voice_speed"] == pytest.approx(1.0)
        assert body["voice_languages"] == [
            "auto",
            "english",
            "tamil",
            "tanglish",
            "hindi",
            "telugu",
            "malayalam",
            "kannada",
            "bengali",
            "marathi",
            "gujarati",
            "punjabi",
            "odia",
            "assamese",
            "urdu",
        ]

        options = body["voice_options"]
        assert len(options) == 12
        by_id = {opt["id"]: opt for opt in options}
        assert by_id["Xb7hH8MSUJpSbSDYk0k2"]["name"] == "Alice"
        assert by_id["onwK4e9ZLuTAKqWW03F9"]["name"] == "Daniel"
        assert "onwK4e9Z4UXaKqWW03v9" not in by_id

    await client.aclose()


@pytest.mark.asyncio
async def test_voice_settings_persistence_jsonb_merge_and_validation_bounds(make_test_app, store) -> None:
    """GET/PATCH /api/settings merges voice prefs into profiles.settings JSONB and enforces strict bounds."""
    app, client = make_test_app(feature_voice=True)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        # 1. Defaults on initial GET
        init_res = await api.get("/api/settings", headers=headers)
        assert init_res.status_code == 200
        init_body = init_res.json()
        assert init_body["voice_enabled"] is True
        assert init_body["voice_id"] == "Xb7hH8MSUJpSbSDYk0k2"
        assert init_body["voice_language"] == "auto"
        assert init_body["voice_speed"] == pytest.approx(1.0)
        assert init_body["voice_auto_detect"] is True

        # 2. Save LLM + web search settings first
        llm_patch = await api.patch(
            "/api/settings",
            json={
                "model": "gpt-4o",
                "temperature": 0.25,
                "system_prompt": "Keep responses structured.",
                "web_search_enabled": False,
            },
            headers=headers,
        )
        assert llm_patch.status_code == 200

        # 3. Save voice settings -> merges cleanly without clobbering existing JSONB keys
        voice_patch = await api.patch(
            "/api/settings",
            json={
                "voice_enabled": False,
                "voice_id": "SAz9YHcvj6GT2YYXdXww",
                "voice_language": "Tanglish",
                "voice_speed": 1.15,
                "voice_auto_detect": False,
            },
            headers=headers,
        )
        assert voice_patch.status_code == 200
        vp = voice_patch.json()
        assert vp["voice_enabled"] is False
        assert vp["voice_id"] == "SAz9YHcvj6GT2YYXdXww"
        assert vp["voice_language"] == "tanglish"
        assert vp["voice_speed"] == pytest.approx(1.15)
        assert vp["voice_auto_detect"] is False
        assert vp["model"] == "gpt-4o"
        assert vp["temperature"] == pytest.approx(0.25)
        assert vp["system_prompt"] == "Keep responses structured."
        assert vp["web_search_enabled"] is False

        # Verify persisted JSONB in profiles.settings
        saved_jsonb = store.profiles[USER_A_ID]["settings"]
        assert saved_jsonb["model"] == "gpt-4o"
        assert saved_jsonb["web_search_enabled"] is False
        assert saved_jsonb["voice_id"] == "SAz9YHcvj6GT2YYXdXww"
        assert saved_jsonb["voice_language"] == "tanglish"
        assert saved_jsonb["voice_speed"] == pytest.approx(1.15)

        # 4. Exact bounds 0.7 and 1.2 pass; out-of-range and invalid IDs/languages return 422
        assert (await api.patch("/api/settings", json={"voice_speed": 0.7}, headers=headers)).status_code == 200
        assert (await api.patch("/api/settings", json={"voice_speed": 1.2}, headers=headers)).status_code == 200
        assert (await api.patch("/api/settings", json={"voice_speed": 0.69}, headers=headers)).status_code == 422
        assert (await api.patch("/api/settings", json={"voice_speed": 1.21}, headers=headers)).status_code == 422
        assert (await api.patch("/api/settings", json={"voice_id": "bad voice!"}, headers=headers)).status_code == 422
        assert (await api.patch("/api/settings", json={"voice_id": "voice/drop"}, headers=headers)).status_code == 422
        assert (await api.patch("/api/settings", json={"voice_language": "klingon"}, headers=headers)).status_code == 422

    await client.aclose()


@pytest.mark.asyncio
async def test_openrouter_env_auto_registers_alongside_primary_provider(make_test_app) -> None:
    captured_headers: list[dict[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured_headers.append(dict(request.headers))
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=sse_bytes(["OpenRouter ok"]),
        )

    # Without key, OpenRouter is not registered
    app_empty, client_empty = make_test_app(
        llm_provider="gemini",
        llm_api_key="AIza-fake-gemini-key",
        openrouter_api_key="",
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app_empty), base_url="http://test"
    ) as api:
        cfg = (await api.get("/api/config")).json()
        assert [p["id"] for p in cfg["providers"]] == ["gemini"]
    await client_empty.aclose()

    # With OPENROUTER_API_KEY set, OpenRouter appears alongside Gemini and sends attribution headers
    app, client = make_test_app(
        llm_handler=handler,
        llm_provider="gemini",
        llm_api_key="AIza-fake-gemini-key",
        openrouter_api_key="sk-or-v1-test-secret",
        openrouter_base_url="https://openrouter.local/api/v1",
        openrouter_available_models="openai/gpt-4o-mini,google/gemini-2.5-flash",
    )
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as api:
        cfg_res = await api.get("/api/config")
        assert cfg_res.status_code == 200
        assert "sk-or-v1-test-secret" not in cfg_res.text
        provider_map = {p["id"]: p for p in cfg_res.json()["providers"]}
        assert set(provider_map.keys()) == {"gemini", "openrouter"}
        assert provider_map["openrouter"]["models"] == [
            "openai/gpt-4o-mini",
            "google/gemini-2.5-flash",
        ]

        patch_res = await api.patch(
            "/api/settings",
            json={"provider": "openrouter", "model": "openai/gpt-4o-mini"},
            headers=headers,
        )
        assert patch_res.status_code == 200

        stream_res = await api.post(
            "/api/chat/stream",
            json={"content": "Ping"},
            headers=headers,
        )
        assert stream_res.status_code == 200
        assert captured_headers[0]["authorization"] == "Bearer sk-or-v1-test-secret"
        assert captured_headers[0]["http-referer"] == "https://rethickransam.github.io/zbot/"
        assert captured_headers[0]["x-title"] == "Z Chatbot"

    await client.aclose()


@pytest.mark.asyncio
async def test_nvidia_nim_env_auto_registers_alongside_primary_provider(make_test_app) -> None:
    captured_headers: list[dict[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured_headers.append(dict(request.headers))
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=sse_bytes(["Qwen via NVIDIA ok"]),
        )

    app, client = make_test_app(
        llm_handler=handler,
        llm_provider="gemini",
        llm_api_key="AIza-fake-gemini-key",
        nvidia_api_key="nvapi-test-secret-nim",
        nvidia_base_url="https://nvidia.local/v1",
        nvidia_available_models="qwen/qwen4-35b-a3b",
    )
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as api:
        cfg_res = await api.get("/api/config")
        assert cfg_res.status_code == 200
        assert "nvapi-test-secret-nim" not in cfg_res.text
        provider_map = {p["id"]: p for p in cfg_res.json()["providers"]}
        assert set(provider_map.keys()) == {"gemini", "nvidia"}
        assert provider_map["nvidia"]["models"] == ["qwen/qwen4-35b-a3b"]

        patch_res = await api.patch(
            "/api/settings",
            json={"provider": "nvidia", "model": "qwen/qwen4-35b-a3b"},
            headers=headers,
        )
        assert patch_res.status_code == 200

        stream_res = await api.post(
            "/api/chat/stream",
            json={"content": "Ping"},
            headers=headers,
        )
        assert stream_res.status_code == 200
        assert captured_headers[0]["authorization"] == "Bearer nvapi-test-secret-nim"

    await client.aclose()
