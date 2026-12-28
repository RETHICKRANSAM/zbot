from __future__ import annotations

import json
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs
from uuid import uuid4

import httpx
import jwt
import pytest
from fastapi import FastAPI
from starlette.requests import Request

from app.config import Settings, get_settings
from app.middleware.errors import AppError, register_exception_handlers
from app.middleware.rate_limit import SlidingWindowRateLimiter, extract_client_ip, rate_limiter
from app.routers import account, feedback
from tests.conftest import TEST_JWT_SECRET, USER_A_ID, USER_B_ID, make_jwt

REPO_ROOT = Path(__file__).resolve().parents[2]


class FullAccountMockStore:
    """In-memory PostgREST simulator covering all user-owned tables with strict RLS."""

    def __init__(self) -> None:
        self.tables: dict[str, list[dict[str, Any]]] = {
            "profiles": [],
            "conversations": [],
            "messages": [],
            "user_memories": [],
            "documents": [],
            "document_chunks": [],
            "generated_images": [],
            "feedback": [],
        }

    @staticmethod
    def _now() -> str:
        return datetime.now(timezone.utc).isoformat()

    @staticmethod
    def _auth_uid(request: httpx.Request) -> str | None:
        auth = request.headers.get("authorization", "")
        if not auth.startswith("Bearer "):
            return None
        token = auth.split(" ", 1)[1]
        try:
            claims = jwt.decode(token, TEST_JWT_SECRET, algorithms=["HS256"], audience="authenticated")
            return str(claims["sub"])
        except Exception:
            return None

    def handle(self, request: httpx.Request) -> httpx.Response:
        uid = self._auth_uid(request)
        if not uid:
            return httpx.Response(401, json={"message": "Unauthorized"})

        table = request.url.path.split("/rest/v1/")[-1]
        if table not in self.tables:
            return httpx.Response(404, json={"message": f"Unknown table {table}"})

        raw_query = request.url.query.decode("utf-8") if isinstance(request.url.query, bytes) else str(request.url.query)
        params = parse_qs(raw_query)
        method = request.method.upper()
        body = json.loads(request.content.decode("utf-8")) if request.content else None

        owner_col = "id" if table == "profiles" else "user_id"
        rows = self.tables[table]
        owned = [r for r in rows if r.get(owner_col) == uid]

        for col in ("id", "message_id", "conversation_id"):
            val = params.get(col, [None])[0]
            if val and val.startswith("eq."):
                target = val[3:]
                owned = [r for r in owned if r.get(col) == target]

        if method == "GET":
            return httpx.Response(200, json=list(owned))

        if method == "POST":
            now = self._now()
            if table == "feedback":
                # Upsert on (message_id, user_id)
                msg_id = body["message_id"]
                existing = next(
                    (r for r in rows if r["user_id"] == uid and r["message_id"] == msg_id),
                    None,
                )
                if existing is not None:
                    existing["rating"] = body["rating"]
                    existing["comment"] = body.get("comment")
                    existing["updated_at"] = now
                    return httpx.Response(200, json=[dict(existing)])
                new_row = {
                    "id": str(uuid4()),
                    "message_id": msg_id,
                    "user_id": uid,
                    "rating": body["rating"],
                    "comment": body.get("comment"),
                    "created_at": now,
                    "updated_at": now,
                }
                rows.append(new_row)
                return httpx.Response(201, json=[dict(new_row)])
            return httpx.Response(405)

        if method == "DELETE":
            to_delete_ids = {r["id"] for r in owned}
            self.tables[table] = [r for r in rows if not (r.get(owner_col) == uid and r["id"] in to_delete_ids)]
            deleted = [{"id": rid} for rid in to_delete_ids]
            return httpx.Response(200, json=deleted)

        return httpx.Response(405)


def _make_router_test_app(store: FullAccountMockStore) -> tuple[FastAPI, httpx.AsyncClient]:
    rate_limiter.reset()
    cfg = Settings(
        _env_file=None,
        supabase_url="https://mock.supabase.co",
        supabase_anon_key="mock-anon-key",
        supabase_jwt_secret=TEST_JWT_SECRET,
    )
    http_client = httpx.AsyncClient(transport=httpx.MockTransport(store.handle))
    app = FastAPI()
    app.dependency_overrides[get_settings] = lambda: cfg
    app.state.http_client = http_client
    register_exception_handlers(app)
    app.include_router(feedback.router)
    app.include_router(account.router)
    return app, http_client


def _seed_two_users(store: FullAccountMockStore) -> dict[str, str]:
    now = datetime.now(timezone.utc).isoformat()
    conv_a = str(uuid4())
    conv_b = str(uuid4())
    msg_a = str(uuid4())
    msg_b = str(uuid4())
    doc_a = str(uuid4())
    doc_b = str(uuid4())

    store.tables["profiles"] = [
        {"id": USER_A_ID, "email": "alice@example.com", "display_name": "Alice", "theme": "dark", "settings": {}, "created_at": now, "updated_at": now},
        {"id": USER_B_ID, "email": "bob@example.com", "display_name": "Bob", "theme": "light", "settings": {}, "created_at": now, "updated_at": now},
    ]
    store.tables["conversations"] = [
        {"id": conv_a, "user_id": USER_A_ID, "title": "Alice Secret Chat", "created_at": now, "updated_at": now},
        {"id": conv_b, "user_id": USER_B_ID, "title": "Bob Private Chat", "created_at": now, "updated_at": now},
    ]
    store.tables["messages"] = [
        {"id": msg_a, "conversation_id": conv_a, "user_id": USER_A_ID, "role": "assistant", "content": "Vanakkam Alice!", "status": "completed", "model": "gemini-3.5-flash-lite", "metadata": {}, "created_at": now, "updated_at": now},
        {"id": msg_b, "conversation_id": conv_b, "user_id": USER_B_ID, "role": "assistant", "content": "Hello Bob!", "status": "completed", "model": "gemini-3.5-flash-lite", "metadata": {}, "created_at": now, "updated_at": now},
    ]
    store.tables["user_memories"] = [
        {"id": str(uuid4()), "user_id": USER_A_ID, "content": "Alice prefers Tanglish replies.", "category": "preference", "created_at": now, "updated_at": now},
        {"id": str(uuid4()), "user_id": USER_B_ID, "content": "Bob prefers Hindi.", "category": "preference", "created_at": now, "updated_at": now},
    ]
    store.tables["documents"] = [
        {"id": doc_a, "user_id": USER_A_ID, "name": "alice.pdf", "created_at": now},
        {"id": doc_b, "user_id": USER_B_ID, "name": "bob.pdf", "created_at": now},
    ]
    store.tables["document_chunks"] = [
        {"id": str(uuid4()), "document_id": doc_a, "user_id": USER_A_ID, "page": 1, "text": "Alice chunk"},
        {"id": str(uuid4()), "document_id": doc_b, "user_id": USER_B_ID, "page": 1, "text": "Bob chunk"},
    ]
    store.tables["generated_images"] = [
        {"id": str(uuid4()), "user_id": USER_A_ID, "prompt": "alice img"},
        {"id": str(uuid4()), "user_id": USER_B_ID, "prompt": "bob img"},
    ]
    return {"conv_a": conv_a, "conv_b": conv_b, "msg_a": msg_a, "msg_b": msg_b}


def _build_request(headers: dict[str, str], client_host: str | None = "127.0.0.1") -> Request:
    raw_headers = [(k.lower().encode("latin-1"), v.encode("latin-1")) for k, v in headers.items()]
    scope: dict[str, Any] = {
        "type": "http",
        "method": "GET",
        "path": "/",
        "headers": raw_headers,
        "client": (client_host, 12345) if client_host is not None else None,
    }
    return Request(scope)


def test_extract_client_ip_uses_rightmost_trusted_hop_and_rejects_spoofing() -> None:
    # Attacker prepends fake IP on the left; reverse proxy appends real IP on the right.
    req = _build_request({"X-Forwarded-For": "1.2.3.4, 198.51.100.42"}, client_host="10.0.0.1")
    assert extract_client_ip(req) == "198.51.100.42"

    # Multi-hop proxy support when explicitly configured
    req_two_proxies = _build_request({"X-Forwarded-For": "1.2.3.4, 203.0.113.9, 10.0.0.5"})
    assert extract_client_ip(req_two_proxies, trusted_proxy_hops=2) == "203.0.113.9"

    # Invalid/injected strings in X-Forwarded-For are ignored cleanly
    req_spoofed = _build_request({"X-Forwarded-For": "evil-header, not_an_ip"}, client_host="192.0.2.77")
    assert extract_client_ip(req_spoofed) == "192.0.2.77"

    # IPv6 + missing peer fallback
    req_v6 = _build_request({"X-Forwarded-For": "spoofed, 2001:db8::1"})
    assert extract_client_ip(req_v6) == "2001:db8::1"
    req_none = _build_request({}, client_host=None)
    assert extract_client_ip(req_none) == "unknown"


def test_rate_limiter_prunes_expired_and_empty_keys(monkeypatch: pytest.MonkeyPatch) -> None:
    now_holder = [100.0]
    monkeypatch.setattr(time, "monotonic", lambda: now_holder[0])

    limiter = SlidingWindowRateLimiter(window_seconds=10, prune_interval_seconds=5, max_keys_before_prune=3)
    limiter.check("user:1", limit=2)
    limiter.check("user:2", limit=2)
    assert len(limiter._hits) == 2

    # Advance past window so user:1 and user:2 expire
    now_holder[0] = 120.0
    limiter.check("user:3", limit=2)
    assert "user:1" not in limiter._hits
    assert "user:2" not in limiter._hits
    assert list(limiter._hits.keys()) == ["user:3"]

    # Exceeding limit raises 429 with Retry-After
    limiter.check("user:3", limit=2)
    with pytest.raises(AppError) as exc_info:
        limiter.check("user:3", limit=2)
    assert exc_info.value.status_code == 429
    assert exc_info.value.headers is not None and "Retry-After" in exc_info.value.headers

    # Explicit prune removes expired buckets and returns count
    now_holder[0] = 140.0
    removed = limiter.prune_expired()
    assert removed == 1
    assert len(limiter._hits) == 0


@pytest.mark.asyncio
async def test_feedback_validation_upsert_and_ownership_isolation() -> None:
    store = FullAccountMockStore()
    ids = _seed_two_users(store)
    app, client = _make_router_test_app(store)
    headers_a = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        # Unauthenticated blocked
        assert (await api.post("/api/feedback", json={"message_id": ids["msg_a"], "rating": 1})).status_code == 401
        assert (await api.get("/api/feedback")).status_code == 401

        # Invalid ratings rejected (0, 2, bool, unknown string)
        for bad_rating in (0, 2, "maybe", True):
            res_bad = await api.post(
                "/api/feedback",
                json={"message_id": ids["msg_a"], "rating": bad_rating},
                headers=headers_a,
            )
            assert res_bad.status_code == 422

        # Cross-user message ownership denied (404)
        res_other = await api.post(
            "/api/feedback",
            json={"message_id": ids["msg_b"], "rating": "up"},
            headers=headers_a,
        )
        assert res_other.status_code == 404

        # Valid string rating "up" -> stored as 1
        res_up = await api.post(
            "/api/feedback",
            json={"message_id": ids["msg_a"], "rating": "up", "comment": "  Super clear!  "},
            headers=headers_a,
        )
        assert res_up.status_code == 200
        body_up = res_up.json()
        assert body_up["rating"] == 1
        assert body_up["comment"] == "Super clear!"

        # Upsert rating -1 ("down") updates same row without duplicating
        res_down = await api.post(
            "/api/feedback",
            json={"message_id": ids["msg_a"], "rating": "down", "comment": "Needs more detail"},
            headers=headers_a,
        )
        assert res_down.status_code == 200
        assert res_down.json()["rating"] == -1
        assert len(store.tables["feedback"]) == 1

        # GET /api/feedback lists only caller's entries
        res_list = await api.get("/api/feedback", params={"message_id": ids["msg_a"]}, headers=headers_a)
        assert res_list.status_code == 200
        assert len(res_list.json()) == 1
        assert res_list.json()[0]["message_id"] == ids["msg_a"]

    await client.aclose()


@pytest.mark.asyncio
async def test_account_export_json_and_markdown_and_rls_safe_delete() -> None:
    store = FullAccountMockStore()
    ids = _seed_two_users(store)
    app, client = _make_router_test_app(store)
    headers_a = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        # Unauthenticated blocked
        assert (await api.get("/api/account/export")).status_code == 401
        assert (await api.delete("/api/account")).status_code == 401

        # Add feedback for Alice
        assert (
            await api.post(
                "/api/feedback",
                json={"message_id": ids["msg_a"], "rating": 1, "comment": "Great"},
                headers=headers_a,
            )
        ).status_code == 200

        # JSON export contains strictly Alice's data (no Bob data, no auth secrets)
        exp_json = await api.get("/api/account/export", params={"format": "json"}, headers=headers_a)
        assert exp_json.status_code == 200
        assert "attachment;" in exp_json.headers.get("content-disposition", "")
        assert exp_json.headers.get("x-content-type-options") == "nosniff"
        assert exp_json.headers.get("cache-control") == "no-store"
        data = exp_json.json()
        assert data["user_id"] == USER_A_ID
        assert data["profile"]["email"] == "alice@example.com"
        assert len(data["conversations"]) == 1 and data["conversations"][0]["title"] == "Alice Secret Chat"
        assert len(data["messages"]) == 1 and data["messages"][0]["content"] == "Vanakkam Alice!"
        assert len(data["memories"]) == 1 and "Tanglish" in data["memories"][0]["content"]
        assert len(data["feedback"]) == 1
        assert "Bob Private Chat" not in exp_json.text
        assert "bob@example.com" not in exp_json.text

        # Markdown export renders readable portable download
        exp_md = await api.get("/api/account/export", params={"format": "markdown"}, headers=headers_a)
        assert exp_md.status_code == 200
        assert "text/markdown" in exp_md.headers.get("content-type", "")
        assert "z-chatbot-export.md" in exp_md.headers.get("content-disposition", "")
        assert "# Z Chatbot Account Data Export" in exp_md.text
        assert "Alice Secret Chat" in exp_md.text
        assert "Vanakkam Alice!" in exp_md.text
        assert "Alice prefers Tanglish replies." in exp_md.text
        assert "Bob Private Chat" not in exp_md.text

        # Invalid format rejected
        assert (await api.get("/api/account/export", params={"format": "xml"}, headers=headers_a)).status_code == 422

        # DELETE /api/account deletes ONLY Alice's rows via caller JWT and explicitly notes auth.users caveat
        del_res = await api.delete("/api/account", headers=headers_a)
        assert del_res.status_code == 200
        del_body = del_res.json()
        assert del_body["status"] == "data_deleted"
        assert del_body["auth_user_deleted"] is False
        assert "auth.users" in del_body["message"]
        assert "Supabase Admin API/Dashboard" in del_body["message"]
        assert del_body["deleted_counts"] == {
            "feedback": 1,
            "document_chunks": 1,
            "documents": 1,
            "user_memories": 1,
            "generated_images": 1,
            "messages": 1,
            "conversations": 1,
            "profiles": 1,
        }

        # Verify Bob's rows across ALL tables remain completely intact
        for table_name, rows in store.tables.items():
            owner_col = "id" if table_name == "profiles" else "user_id"
            assert all(r.get(owner_col) == USER_B_ID for r in rows), f"Alice row leaked in {table_name}"
            if table_name != "feedback":
                assert len(rows) == 1, f"Bob row unexpectedly deleted in {table_name}"

    await client.aclose()


def test_nginx_security_headers_dockerfile_npm_ci_and_diagnosis_updated() -> None:
    nginx_conf = (REPO_ROOT / "frontend" / "nginx.conf").read_text(encoding="utf-8")
    assert 'X-Content-Type-Options "nosniff"' in nginx_conf
    assert 'X-Frame-Options "DENY"' in nginx_conf
    assert 'Referrer-Policy "strict-origin-when-cross-origin"' in nginx_conf
    assert 'Permissions-Policy "microphone=(self), camera=()"' in nginx_conf

    dockerfile = (REPO_ROOT / "frontend" / "Dockerfile").read_text(encoding="utf-8")
    assert "RUN npm ci" in dockerfile
    assert "RUN npm install" not in dockerfile

    diagnosis = (REPO_ROOT / "GEMINI_ERROR_DIAGNOSIS.md").read_text(encoding="utf-8")
    assert "23e7600" in diagnosis
    assert "thinking_level=minimal" in diagnosis
    assert "first_token_timeout=5s" in diagnosis
    assert "not yet deployed on Render" in diagnosis
