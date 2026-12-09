from __future__ import annotations

import json
import time
from collections.abc import Callable
from datetime import datetime, timezone
from typing import Any
from urllib.parse import parse_qs
from uuid import uuid4

import httpx
import jwt
import pytest

from app.config import Settings
from app.main import create_app
from app.middleware.rate_limit import rate_limiter

TEST_JWT_SECRET = "test-super-secret-jwt-key-minimum-32-bytes"
USER_A_ID = "11111111-1111-1111-1111-111111111111"
USER_B_ID = "22222222-2222-2222-2222-222222222222"


def make_jwt(
    user_id: str = USER_A_ID,
    email: str = "alice@example.com",
    exp_offset: int = 3600,
    user_metadata: dict[str, Any] | None = None,
) -> str:
    now = int(time.time())
    payload: dict[str, Any] = {
        "sub": user_id,
        "email": email,
        "aud": "authenticated",
        "iat": now,
        "exp": now + exp_offset,
    }
    if user_metadata is not None:
        payload["user_metadata"] = user_metadata
    return jwt.encode(payload, TEST_JWT_SECRET, algorithm="HS256")


class InMemorySupabaseStore:
    """Simulates Supabase PostgREST + RLS isolation in-memory for backend integration tests."""

    def __init__(self) -> None:
        self.profiles: dict[str, dict[str, Any]] = {}
        self.conversations: dict[str, dict[str, Any]] = {}
        self.messages: dict[str, dict[str, Any]] = {}
        self.generated_images: dict[str, dict[str, Any]] = {}
        self.storage_objects: dict[tuple[str, str], tuple[bytes, str]] = {}

    @staticmethod
    def _now_iso() -> str:
        return datetime.now(timezone.utc).isoformat()

    @staticmethod
    def _decode_user_from_auth(auth_header: str | None) -> str | None:
        if not auth_header or not auth_header.startswith("Bearer "):
            return None
        token = auth_header.split(" ", 1)[1]
        try:
            claims = jwt.decode(
                token,
                TEST_JWT_SECRET,
                algorithms=["HS256"],
                audience="authenticated",
            )
            return str(claims["sub"])
        except Exception:
            return None

    def handle_rest(self, request: httpx.Request) -> httpx.Response:
        uid = self._decode_user_from_auth(request.headers.get("authorization"))
        if not uid:
            return httpx.Response(401, json={"message": "Unauthorized"})

        table = request.url.path.split("/rest/v1/")[-1]
        raw_query = (
            request.url.query.decode("utf-8")
            if isinstance(request.url.query, bytes)
            else str(request.url.query)
        )
        params = parse_qs(raw_query)
        method = request.method.upper()
        body = json.loads(request.content.decode("utf-8")) if request.content else None

        if table == "profiles":
            return self._handle_profiles(uid, method, params, body)
        if table == "conversations":
            return self._handle_conversations(uid, method, params, body)
        if table == "messages":
            return self._handle_messages(uid, method, params, body)
        if table == "generated_images":
            return self._handle_generated_images(uid, method, params, body)
        return httpx.Response(404, json={"message": "Table not found"})

    def _handle_profiles(
        self, uid: str, method: str, params: dict[str, list[str]], body: Any
    ) -> httpx.Response:
        if method == "GET":
            row = self.profiles.get(uid)
            return httpx.Response(200, json=[row] if row else [])
        if method == "POST":
            now = self._now_iso()
            existing = self.profiles.get(uid)
            if existing:
                return httpx.Response(200, json=[existing])
            row = {
                "id": uid,
                "email": body.get("email"),
                "display_name": body.get("display_name"),
                "avatar_url": body.get("avatar_url"),
                "theme": body.get("theme", "system"),
                "settings": body.get("settings", {}),
                "created_at": now,
                "updated_at": now,
            }
            self.profiles[uid] = row
            return httpx.Response(201, json=[row])
        if method == "PATCH":
            row = self.profiles.get(uid)
            if not row:
                return httpx.Response(200, json=[])
            row.update(body)
            row["updated_at"] = self._now_iso()
            return httpx.Response(200, json=[row])
        return httpx.Response(405)

    def _handle_conversations(
        self, uid: str, method: str, params: dict[str, list[str]], body: Any
    ) -> httpx.Response:
        # Enforce RLS: user can only see/touch their own rows
        owned = [c for c in self.conversations.values() if c["user_id"] == uid]
        id_filter = params.get("id", [None])[0]
        if id_filter and id_filter.startswith("eq."):
            target_id = id_filter[3:]
            owned = [c for c in owned if c["id"] == target_id]

        if method == "GET":
            title_filter = params.get("title", [None])[0]
            if title_filter and title_filter.startswith("ilike.*") and title_filter.endswith("*"):
                needle = title_filter[7:-1].lower()
                owned = [c for c in owned if needle in c["title"].lower()]
            owned.sort(key=lambda c: c["updated_at"], reverse=True)
            return httpx.Response(200, json=owned)

        if method == "POST":
            now = self._now_iso()
            cid = str(uuid4())
            row = {
                "id": cid,
                "user_id": uid,
                "title": body.get("title", "New Chat"),
                "created_at": now,
                "updated_at": now,
            }
            self.conversations[cid] = row
            return httpx.Response(201, json=[row])

        if method == "PATCH":
            if not owned:
                return httpx.Response(200, json=[])
            for row in owned:
                row.update(body)
                row["updated_at"] = self._now_iso()
            return httpx.Response(200, json=owned)

        if method == "DELETE":
            if not owned:
                return httpx.Response(200, json=[])
            deleted = []
            for row in owned:
                cid = row["id"]
                self.conversations.pop(cid, None)
                # Cascade delete messages
                to_del = [mid for mid, m in self.messages.items() if m["conversation_id"] == cid]
                for mid in to_del:
                    self.messages.pop(mid, None)
                deleted.append({"id": cid})
            return httpx.Response(200, json=deleted)

        return httpx.Response(405)

    def _handle_messages(
        self, uid: str, method: str, params: dict[str, list[str]], body: Any
    ) -> httpx.Response:
        # RLS on messages: must match user_id AND belong to a conversation owned by uid
        owned = [
            m
            for m in self.messages.values()
            if m["user_id"] == uid
            and m["conversation_id"] in self.conversations
            and self.conversations[m["conversation_id"]]["user_id"] == uid
        ]

        cid_filter = params.get("conversation_id", [None])[0]
        if cid_filter and cid_filter.startswith("eq."):
            cid = cid_filter[3:]
            owned = [m for m in owned if m["conversation_id"] == cid]

        id_filter = params.get("id", [None])[0]
        if id_filter and id_filter.startswith("eq."):
            mid = id_filter[3:]
            owned = [m for m in owned if m["id"] == mid]

        created_gte = params.get("created_at", [None])[0]
        if created_gte and created_gte.startswith("gte."):
            cutoff = created_gte[4:]
            owned = [m for m in owned if m["created_at"] >= cutoff]

        if method == "GET":
            owned.sort(key=lambda m: m["created_at"])
            return httpx.Response(200, json=owned)

        if method == "POST":
            cid = body["conversation_id"]
            conv = self.conversations.get(cid)
            if not conv or conv["user_id"] != uid:
                return httpx.Response(403, json={"message": "RLS violation"})
            now = self._now_iso()
            mid = str(uuid4())
            row = {
                "id": mid,
                "conversation_id": cid,
                "user_id": uid,
                "role": body["role"],
                "content": body.get("content", ""),
                "status": body.get("status", "completed"),
                "model": body.get("model"),
                "metadata": body.get("metadata", {}),
                "created_at": now,
                "updated_at": now,
            }
            self.messages[mid] = row
            conv["updated_at"] = now
            return httpx.Response(201, json=[row])

        if method == "PATCH":
            if not owned:
                return httpx.Response(200, json=[])
            for row in owned:
                row.update(body)
                row["updated_at"] = self._now_iso()
            return httpx.Response(200, json=owned)

        if method == "DELETE":
            for row in owned:
                self.messages.pop(row["id"], None)
            return httpx.Response(200, json=[])

        return httpx.Response(405)

    def _handle_generated_images(
        self, uid: str, method: str, params: dict[str, list[str]], body: Any
    ) -> httpx.Response:
        owned = [img for img in self.generated_images.values() if img["user_id"] == uid]
        id_filter = params.get("id", [None])[0]
        if id_filter and id_filter.startswith("eq."):
            target_id = id_filter[3:]
            owned = [img for img in owned if img["id"] == target_id]
        conv_filter = params.get("conversation_id", [None])[0]
        if conv_filter and conv_filter.startswith("eq."):
            target_conv = conv_filter[3:]
            owned = [img for img in owned if img.get("conversation_id") == target_conv]

        if method == "GET":
            owned.sort(key=lambda r: r["created_at"], reverse=True)
            limit_raw = params.get("limit", [None])[0]
            if limit_raw and limit_raw.isdigit():
                owned = owned[: int(limit_raw)]
            return httpx.Response(200, json=owned)

        if method == "POST":
            conv_id = body.get("conversation_id")
            if conv_id and (conv_id not in self.conversations or self.conversations[conv_id]["user_id"] != uid):
                return httpx.Response(403, json={"message": "Conversation RLS violation"})
            now = self._now_iso()
            img_id = body.get("id") or str(uuid4())
            row = {
                "id": img_id,
                "user_id": uid,
                "conversation_id": conv_id,
                "parent_image_id": body.get("parent_image_id"),
                "original_image_id": body.get("original_image_id"),
                "prompt": body["prompt"],
                "model": body["model"],
                "image_type": body["image_type"],
                "aspect_ratio": body.get("aspect_ratio", "1:1"),
                "mime_type": body.get("mime_type", "image/png"),
                "storage_path": body["storage_path"],
                "created_at": now,
                "updated_at": now,
            }
            self.generated_images[img_id] = row
            return httpx.Response(201, json=[row])

        return httpx.Response(405)

    def handle_storage(self, request: httpx.Request) -> httpx.Response:
        uid = self._decode_user_from_auth(request.headers.get("authorization"))
        if not uid:
            return httpx.Response(401, json={"message": "Unauthorized"})

        path = request.url.path.split("/storage/v1/object/", 1)[-1]
        method = request.method.upper()

        if method == "POST" and path.startswith("sign/"):
            rest = path[len("sign/") :]
            bucket, obj_path = rest.split("/", 1)
            owner_prefix = obj_path.split("/", 1)[0]
            if owner_prefix != uid or (bucket, obj_path) not in self.storage_objects:
                return httpx.Response(404, json={"message": "Object not found"})
            return httpx.Response(
                200,
                json={"signedURL": f"/object/sign/{bucket}/{obj_path}?token=mock-signed-{uid[:8]}"},
            )

        if method == "GET" and path.startswith("authenticated/"):
            rest = path[len("authenticated/") :]
            bucket, obj_path = rest.split("/", 1)
            owner_prefix = obj_path.split("/", 1)[0]
            if owner_prefix != uid or (bucket, obj_path) not in self.storage_objects:
                return httpx.Response(404, json={"message": "Object not found"})
            data, mime = self.storage_objects[(bucket, obj_path)]
            return httpx.Response(200, headers={"content-type": mime}, content=data)

        if method == "POST" and "/" in path:
            bucket, obj_path = path.split("/", 1)
            owner_prefix = obj_path.split("/", 1)[0]
            if owner_prefix != uid:
                return httpx.Response(403, json={"message": "Storage RLS denied"})
            mime = request.headers.get("content-type", "image/png")
            self.storage_objects[(bucket, obj_path)] = (bytes(request.content), mime)
            return httpx.Response(200, json={"Key": f"{bucket}/{obj_path}"})

        return httpx.Response(404, json={"message": "Unsupported storage route"})


def sse_bytes(chunks: list[str]) -> bytes:
    lines: list[str] = []
    for text in chunks:
        payload = json.dumps({"choices": [{"delta": {"content": text}, "finish_reason": None}]})
        lines.append(f"data: {payload}\n\n")
    lines.append('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n')
    lines.append("data: [DONE]\n\n")
    return "".join(lines).encode("utf-8")


@pytest.fixture
def store() -> InMemorySupabaseStore:
    return InMemorySupabaseStore()


@pytest.fixture
def make_test_app(store: InMemorySupabaseStore):
    rate_limiter.reset()

    def _factory(
        llm_handler: Callable[[httpx.Request], httpx.Response] | None = None,
        tavily_handler: Callable[[httpx.Request], httpx.Response] | None = None,
        **setting_overrides: Any,
    ):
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
            "rate_limit_chat_per_minute": 30,
        }
        defaults.update(setting_overrides)
        cfg = Settings(_env_file=None, **defaults)

        def default_llm_handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200,
                headers={"content-type": "text/event-stream"},
                content=sse_bytes(["Hello ", "from ", "Z Chatbot!"]),
            )

        handler = llm_handler or default_llm_handler

        def router_transport(request: httpx.Request) -> httpx.Response:
            if str(request.url).startswith("https://mock.supabase.co/rest/v1/"):
                return store.handle_rest(request)
            if str(request.url).startswith("https://mock.supabase.co/storage/v1/"):
                return store.handle_storage(request)
            if str(request.url).startswith("https://api.tavily.com/search"):
                if tavily_handler is not None:
                    return tavily_handler(request)
                return httpx.Response(
                    401,
                    json={"detail": {"error": "No Tavily mock handler configured for test."}},
                )
            if "/chat/completions" in str(request.url):
                return handler(request)
            return httpx.Response(404, json={"error": "Unexpected test URL"})

        client = httpx.AsyncClient(transport=httpx.MockTransport(router_transport))
        app = create_app(settings=cfg, http_client=client)
        return app, client

    return _factory
