from __future__ import annotations

import asyncio
from types import SimpleNamespace

import httpx
import jwt
import pytest

import app.auth.dependencies as auth_deps
from app.auth.dependencies import _JWKSCache, _VerifiedTokenCache, verify_supabase_token
from app.config import Settings
from app.db.supabase_client import SupabaseUserDB
from app.schemas.models import ChatStreamRequest
from app.services.chat_service import ChatService
from app.services.llm_service import LLMService, _build_gemini_thinking_config, _default_genai_client_factory
from tests.conftest import TEST_JWT_SECRET, USER_A_ID, make_jwt


@pytest.mark.asyncio
async def test_jwks_cache_coalesces_concurrent_requests_and_fallback_caches_user() -> None:
    """Concurrent startup JWKS fetches share 1 request, and /auth/v1/user fallback caches within token lifetime."""
    jwks_calls = 0
    auth_user_calls = 0

    from cryptography.hazmat.primitives.asymmetric import ec
    import json

    priv = ec.generate_private_key(ec.SECP256R1())
    pub_jwk = json.loads(jwt.algorithms.ECAlgorithm.to_jwk(priv.public_key()))
    pub_jwk["kid"] = "kid-coalesce"
    pub_jwk["alg"] = "ES256"

    cache = _JWKSCache(ttl_seconds=3600)

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal jwks_calls, auth_user_calls
        if request.url.path.endswith("/.well-known/jwks.json"):
            jwks_calls += 1
            return httpx.Response(200, json={"keys": [pub_jwk]})
        if request.url.path.endswith("/auth/v1/user"):
            auth_user_calls += 1
            return httpx.Response(
                200,
                json={"id": USER_A_ID, "email": "alice@example.com", "user_metadata": {"full_name": "Alice"}},
            )
        return httpx.Response(404)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as hc:
        keys = await asyncio.gather(
            cache.get_signing_key("https://mock.supabase.co", "kid-coalesce", hc),
            cache.get_signing_key("https://mock.supabase.co", "kid-coalesce", hc),
            cache.get_signing_key("https://mock.supabase.co", "kid-coalesce", hc),
        )
        assert all(k is not None for k in keys)
        assert jwks_calls == 1

        # Verify fallback auth endpoint caching when token cannot verify locally (missing kid / opaque HS token without secret)
        auth_deps._verified_token_cache = _VerifiedTokenCache()
        cfg = Settings(_env_file=None, supabase_url="https://mock.supabase.co", supabase_anon_key="mock-anon")
        hs_tok = make_jwt(USER_A_ID)
        u1 = await verify_supabase_token(hs_tok, cfg, hc)
        u2 = await verify_supabase_token(hs_tok, cfg, hc)
        assert u1.id == USER_A_ID
        assert u2.id == USER_A_ID
        assert auth_user_calls == 1


@pytest.mark.asyncio
async def test_profile_cache_reduces_reads_and_skips_list_messages_on_new_chat() -> None:
    """New conversations skip list_messages RTT, and profile cache hits until update_profile invalidates."""
    calls: list[tuple[str, str]] = []
    profile_row = {
        "id": USER_A_ID,
        "email": "alice@example.com",
        "display_name": "Alice",
        "avatar_url": None,
        "theme": "dark",
        "settings": {},
    }
    conv_row = {
        "id": "conv-1",
        "user_id": USER_A_ID,
        "title": "Hello fast",
        "created_at": "2026-12-18T00:00:00Z",
        "updated_at": "2026-12-18T00:00:00Z",
    }

    def handler(request: httpx.Request) -> httpx.Response:
        table = request.url.path.split("/rest/v1/")[-1]
        calls.append((request.method, table))
        if table == "profiles" and request.method == "GET":
            return httpx.Response(200, json=[profile_row])
        if table == "profiles" and request.method == "PATCH":
            return httpx.Response(200, json=[{**profile_row, "theme": "light"}])
        if table == "conversations" and request.method == "POST":
            return httpx.Response(201, json=[conv_row])
        if table == "messages" and request.method == "POST":
            return httpx.Response(
                201,
                json=[
                    {
                        "id": "msg-1",
                        "conversation_id": "conv-1",
                        "user_id": USER_A_ID,
                        "role": "assistant",
                        "content": "",
                        "status": "streaming",
                        "model": "gemini-3.5-flash-lite",
                        "metadata": {},
                        "created_at": "2026-12-18T00:00:01Z",
                        "updated_at": "2026-12-18T00:00:01Z",
                    }
                ],
            )
        return httpx.Response(200, json=[])

    cfg = Settings(
        _env_file=None,
        supabase_url="https://mock.supabase.co",
        supabase_anon_key="mock-anon",
        supabase_jwt_secret=TEST_JWT_SECRET,
        llm_provider="gemini",
        llm_api_key="test-key",
    )
    user = auth_deps.AuthenticatedUser(id=USER_A_ID, email="alice@example.com", access_token=make_jwt(USER_A_ID))
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as hc:
        db = SupabaseUserDB(cfg, hc)
        llm = LLMService(cfg, hc)
        chat = ChatService(cfg, db, llm)

        await chat.prepare_turn(user, ChatStreamRequest(content="Hello fast"))
        # New chat should NOT call GET messages, and second prepare_turn reuses cached profile.
        assert ("GET", "messages") not in calls
        assert calls.count(("GET", "profiles")) == 1

        calls.clear()
        await chat.prepare_turn(user, ChatStreamRequest(content="Hello again"))
        assert ("GET", "profiles") not in calls

        # Updating profile refreshes cache with updated data.
        updated = await db.update_profile(user, {"theme": "light"})
        assert updated["theme"] == "light"
        again = await db.get_or_create_profile(user)
        assert again["theme"] == "light"


@pytest.mark.asyncio
async def test_default_genai_client_reused_and_thinking_config_selected() -> None:
    """Default genai.Client factory caches per (event loop, key, timeout) and resolves Gemini ThinkingConfig cleanly."""
    c1 = _default_genai_client_factory("dummy-key-123", 30000)
    c2 = _default_genai_client_factory("dummy-key-123", 30000)
    c3 = _default_genai_client_factory("dummy-key-456", 30000)
    assert c1 is c2
    assert c1 is not c3

    tc3 = _build_gemini_thinking_config("gemini-3.5-flash-lite", "minimal")
    assert tc3 is not None and tc3.thinking_level == "MINIMAL" or str(tc3.thinking_level).lower().endswith("minimal")

    tc25 = _build_gemini_thinking_config("gemini-2.5-flash", "minimal")
    assert tc25 is not None and tc25.thinking_budget == 0

    assert _build_gemini_thinking_config("gemini-3.5-flash-lite", "off") is None


@pytest.mark.asyncio
async def test_stalled_gemini_model_falls_back_immediately_to_fast_default(make_test_app) -> None:
    """When selected secondary model (e.g. gemini-3.5-flash) stalls past first-token timeout, switch immediately to fast default."""
    called_models: list[str] = []

    class StallingThenFastGenAI:
        def __init__(self) -> None:
            async def _generate_content_stream(**kwargs: Any):
                m = kwargs["model"]
                called_models.append(m)
                if m == "gemini-3.5-flash":
                    await asyncio.sleep(0.5)
                    raise AssertionError("Should have timed out and switched before sleep completed")

                async def fast_gen():
                    yield SimpleNamespace(
                        candidates=[
                            SimpleNamespace(
                                content=SimpleNamespace(parts=[SimpleNamespace(text="Fast reply from lite.", thought=False)]),
                                grounding_metadata=None,
                                finish_reason="STOP",
                            )
                        ]
                    )

                return fast_gen()

            self.aio = SimpleNamespace(
                models=SimpleNamespace(generate_content_stream=_generate_content_stream)
            )

    app, client = make_test_app(
        llm_provider="gemini",
        llm_base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        llm_default_model="gemini-3.5-flash-lite",
        llm_available_models="gemini-3.5-flash-lite,gemini-3.5-flash",
        llm_first_token_timeout_seconds=0.05,
        llm_retry_base_delay_seconds=0.01,
        feature_web_search=False,
    )
    app.state.genai_client_factory = lambda _k, _t: StallingThenFastGenAI()
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        await api.patch("/api/settings", json={"model": "gemini-3.5-flash"}, headers=headers)
        res = await api.post("/api/chat/stream", json={"content": "diff between docker image and container"}, headers=headers)
        assert res.status_code == 200
        assert "event: retry" in res.text
        assert "model_fallback" in res.text
        assert "Fast reply from lite." in res.text
        assert called_models == ["gemini-3.5-flash", "gemini-3.5-flash-lite"]

    await client.aclose()
