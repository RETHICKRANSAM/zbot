from __future__ import annotations

import time

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec

from tests.conftest import USER_A_ID, make_jwt


@pytest.mark.asyncio
async def test_protected_routes_reject_missing_or_invalid_tokens(make_test_app) -> None:
    """F1: Protected routes reject requests without a valid Supabase JWT."""
    app, client = make_test_app()
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        protected = [
            ("GET", "/api/auth/me", None),
            ("GET", "/api/settings", None),
            ("PATCH", "/api/settings", {"theme": "dark"}),
            ("GET", "/api/conversations", None),
            ("POST", "/api/conversations", {"title": "Secret"}),
            ("POST", "/api/chat/stream", {"content": "Hi"}),
            (
                "POST",
                "/api/chat/stop",
                {
                    "conversation_id": "11111111-1111-1111-1111-111111111111",
                    "message_id": "22222222-2222-2222-2222-222222222222",
                },
            ),
        ]

        for method, path, payload in protected:
            r_missing = await api.request(method, path, json=payload)
            assert r_missing.status_code == 401, f"{method} {path} did not reject missing token"

            r_bad = await api.request(
                method,
                path,
                json=payload,
                headers={"Authorization": "Bearer not.a.valid.jwt"},
            )
            assert r_bad.status_code == 401, f"{method} {path} did not reject invalid token"

            expired = make_jwt(exp_offset=-60)
            r_expired = await api.request(
                method,
                path,
                json=payload,
                headers={"Authorization": f"Bearer {expired}"},
            )
            assert r_expired.status_code == 401, f"{method} {path} did not reject expired token"

        # Valid token succeeds
        valid = make_jwt(USER_A_ID, "alice@example.com")
        r_ok = await api.get("/api/auth/me", headers={"Authorization": f"Bearer {valid}"})
        assert r_ok.status_code == 200
        assert r_ok.json() == {"id": USER_A_ID, "email": "alice@example.com"}

    await client.aclose()


@pytest.mark.asyncio
async def test_google_oauth_profile_sync_without_duplicates(make_test_app, store) -> None:
    """Google OAuth metadata syncs full_name, email, and avatar_url without duplicating profiles."""
    app, client = make_test_app()
    google_token = make_jwt(
        USER_A_ID,
        "alice@gmail.com",
        user_metadata={
            "full_name": "Alice Cooper",
            "picture": "https://lh3.googleusercontent.com/a/avatar123",
        },
    )
    headers = {"Authorization": f"Bearer {google_token}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        res1 = await api.get("/api/settings", headers=headers)
        assert res1.status_code == 200
        data1 = res1.json()
        assert data1["id"] == USER_A_ID
        assert data1["email"] == "alice@gmail.com"
        assert data1["display_name"] == "Alice Cooper"
        assert data1["avatar_url"] == "https://lh3.googleusercontent.com/a/avatar123"

        # Repeated login reuses single profile row
        res2 = await api.get("/api/settings", headers=headers)
        assert res2.status_code == 200
        assert len(store.profiles) == 1

        # Reject unsafe avatar URL schemes
        bad = await api.patch(
            "/api/settings",
            json={"avatar_url": "javascript:alert(1)"},
            headers=headers,
        )
        assert bad.status_code == 422

    await client.aclose()


@pytest.mark.asyncio
async def test_clock_skew_future_iat_accepted_with_leeway_and_jwks_fallback(make_test_app) -> None:
    """Small clock skew (future iat from Supabase UTC) is accepted instead of causing instant logout."""
    now = int(time.time())
    app, client = make_test_app()
    skewed_hs = jwt.encode(
        {
            "sub": USER_A_ID,
            "email": "alice@gmail.com",
            "aud": "authenticated",
            "iat": now + 15,
            "exp": now + 3600,
        },
        "test-super-secret-jwt-key-minimum-32-bytes",
        algorithm="HS256",
    )
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        res = await api.get("/api/auth/me", headers={"Authorization": f"Bearer {skewed_hs}"})
        assert res.status_code == 200
        assert res.json()["id"] == USER_A_ID

    await client.aclose()

    # ES256 JWKS token whose iat exceeds 30s leeway falls back cleanly to /auth/v1/user
    priv = ec.generate_private_key(ec.SECP256R1())
    jwk_dict = jwt.algorithms.ECAlgorithm.to_jwk(priv.public_key(), as_dict=True)
    jwk_dict["kid"] = "test-es256-kid"
    jwk_dict["alg"] = "ES256"
    skewed_es = jwt.encode(
        {
            "sub": USER_A_ID,
            "email": "alice@gmail.com",
            "aud": "authenticated",
            "iat": now + 120,
            "exp": now + 3600,
        },
        priv,
        algorithm="ES256",
        headers={"kid": "test-es256-kid"},
    )

    import app.auth.dependencies as auth_deps
    from app.auth.dependencies import _JWKSCache, verify_supabase_token
    from app.config import Settings

    auth_deps._jwks_cache = _JWKSCache()

    def es_transport(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/.well-known/jwks.json"):
            return httpx.Response(200, json={"keys": [jwk_dict]})
        if request.url.path.endswith("/auth/v1/user"):
            return httpx.Response(
                200,
                json={"id": USER_A_ID, "email": "alice@gmail.com", "user_metadata": {"full_name": "Alice"}},
            )
        return httpx.Response(404)

    async with httpx.AsyncClient(transport=httpx.MockTransport(es_transport)) as hc:
        cfg = Settings(_env_file=None, supabase_url="https://mock.supabase.co", supabase_anon_key="mock-anon")
        user = await verify_supabase_token(skewed_es, cfg, hc)
        assert user.id == USER_A_ID
        assert user.full_name == "Alice"
