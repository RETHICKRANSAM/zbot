from __future__ import annotations

import json
from datetime import datetime, timezone
from types import SimpleNamespace
from typing import Any
from urllib.parse import parse_qs
from uuid import uuid4

import httpx
import jwt
import pytest

from app.config import Settings
from app.main import create_app
from app.middleware.rate_limit import rate_limiter
from tests.conftest import TEST_JWT_SECRET, USER_A_ID, USER_B_ID, make_jwt, sse_bytes


def _parse_sse(raw: str) -> list[tuple[str, dict[str, Any]]]:
    events: list[tuple[str, dict[str, Any]]] = []
    for block in raw.strip().split("\n\n"):
        if not block.strip() or block.strip().startswith(":"):
            continue
        event_name = "message"
        data_line = ""
        for line in block.splitlines():
            if line.startswith("event:"):
                event_name = line.split(":", 1)[1].strip()
            elif line.startswith("data:"):
                data_line = line.split(":", 1)[1].strip()
        if data_line:
            events.append((event_name, json.loads(data_line)))
    return events


def _fake_embedding(dim: int = 1536) -> list[float]:
    vec = [0.0] * dim
    vec[0] = 3.0
    vec[1] = 4.0
    return vec


class FakeEmbeddingModels:
    def __init__(self, *, dim: int = 1536, side_effect: Exception | None = None) -> None:
        self.dim = dim
        self.side_effect = side_effect
        self.calls: list[dict[str, Any]] = []

    async def embed_content(self, *, model: str, contents: Any, config: Any = None) -> Any:
        self.calls.append({"model": model, "contents": contents, "config": config})
        if self.side_effect is not None:
            raise self.side_effect
        texts = contents if isinstance(contents, list) else [contents]
        return SimpleNamespace(
            embeddings=[SimpleNamespace(values=_fake_embedding(self.dim)) for _ in texts]
        )


def _fake_embedding_factory(models: FakeEmbeddingModels):
    def _factory(_api_key: str, _timeout_ms: int) -> Any:
        return SimpleNamespace(aio=SimpleNamespace(models=models))

    return _factory


class Wave2MockSupabase:
    """In-memory Supabase PostgREST + RPC + Storage simulator for Wave 2 end-to-end tests."""

    def __init__(self) -> None:
        self.profiles: dict[str, dict[str, Any]] = {}
        self.conversations: dict[str, dict[str, Any]] = {}
        self.messages: dict[str, dict[str, Any]] = {}
        self.user_memories: dict[str, dict[str, Any]] = {}
        self.documents: dict[str, dict[str, Any]] = {}
        self.document_chunks: dict[str, dict[str, Any]] = {}
        self.generated_images: dict[str, dict[str, Any]] = {}
        self.feedback: dict[str, dict[str, Any]] = {}
        self.storage_objects: dict[tuple[str, str], tuple[bytes, str]] = {}
        self._tick = 0

    def _next_iso(self) -> str:
        # Guarantee strictly increasing timestamps across sequential inserts within fast tests.
        self._tick += 1
        return f"2026-12-28T10:00:{self._tick // 60:02d}.{self._tick % 60:02d}0000+00:00"

    @staticmethod
    def _decode_uid(auth_header: str | None) -> str | None:
        if not auth_header or not auth_header.startswith("Bearer "):
            return None
        token = auth_header.split(" ", 1)[1]
        try:
            claims = jwt.decode(
                token, TEST_JWT_SECRET, algorithms=["HS256"], audience="authenticated"
            )
            return str(claims["sub"])
        except Exception:
            return None

    def handle_rest(self, request: httpx.Request) -> httpx.Response:
        uid = self._decode_uid(request.headers.get("authorization"))
        if not uid:
            return httpx.Response(401, json={"message": "Unauthorized"})

        path = request.url.path.split("/rest/v1/", 1)[-1]
        raw_query = (
            request.url.query.decode("utf-8")
            if isinstance(request.url.query, bytes)
            else str(request.url.query)
        )
        params = parse_qs(raw_query)
        method = request.method.upper()
        body = json.loads(request.content.decode("utf-8")) if request.content else None

        if path.startswith("rpc/"):
            rpc_name = path[4:]
            if rpc_name == "match_user_memories":
                matches = [
                    {
                        "id": row["id"],
                        "content": row["content"],
                        "category": row["category"],
                        "similarity": 0.91,
                    }
                    for row in self.user_memories.values()
                    if row["user_id"] == uid
                ]
                return httpx.Response(200, json=matches[: int(body.get("match_count", 5))])
            if rpc_name == "match_document_chunks":
                matches = []
                for chunk in self.document_chunks.values():
                    if chunk["user_id"] != uid:
                        continue
                    doc = self.documents.get(chunk["document_id"])
                    if not doc or doc.get("status") != "ready":
                        continue
                    matches.append(
                        {
                            "id": chunk["id"],
                            "document_id": chunk["document_id"],
                            "document_name": doc["name"],
                            "page": chunk["page"],
                            "text": chunk["text"],
                            "similarity": 0.89,
                        }
                    )
                return httpx.Response(200, json=matches[: int(body.get("match_count", 5))])
            return httpx.Response(404, json={"message": f"Unknown RPC {rpc_name}"})

        if path == "profiles":
            return self._handle_profiles(uid, method, body)
        if path == "conversations":
            return self._handle_simple(self.conversations, uid, method, params, body, owner_col="user_id")
        if path == "messages":
            return self._handle_messages(uid, method, params, body)
        if path == "user_memories":
            return self._handle_simple(self.user_memories, uid, method, params, body, owner_col="user_id")
        if path == "documents":
            return self._handle_simple(self.documents, uid, method, params, body, owner_col="user_id")
        if path == "document_chunks":
            return self._handle_chunks(uid, method, params, body)
        if path == "generated_images":
            return self._handle_simple(self.generated_images, uid, method, params, body, owner_col="user_id")
        if path == "feedback":
            return self._handle_feedback(uid, method, params, body)
        return httpx.Response(404, json={"message": f"Unknown table {path}"})

    def _handle_profiles(self, uid: str, method: str, body: Any) -> httpx.Response:
        if method == "GET":
            row = self.profiles.get(uid)
            return httpx.Response(200, json=[row] if row else [])
        if method == "POST":
            existing = self.profiles.get(uid)
            if existing:
                return httpx.Response(200, json=[existing])
            now = self._next_iso()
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
            row["updated_at"] = self._next_iso()
            return httpx.Response(200, json=[row])
        if method == "DELETE":
            deleted = self.profiles.pop(uid, None)
            return httpx.Response(200, json=[{"id": uid}] if deleted else [])
        return httpx.Response(405)

    def _handle_simple(
        self,
        bucket: dict[str, dict[str, Any]],
        uid: str,
        method: str,
        params: dict[str, list[str]],
        body: Any,
        *,
        owner_col: str,
    ) -> httpx.Response:
        owned = [r for r in bucket.values() if r.get(owner_col) == uid]
        id_filter = params.get("id", [None])[0]
        if id_filter and id_filter.startswith("eq."):
            target = id_filter[3:]
            owned = [r for r in owned if r["id"] == target]

        if method == "GET":
            owned.sort(key=lambda r: r.get("updated_at", r.get("created_at", "")), reverse=True)
            return httpx.Response(200, json=list(owned))
        if method == "POST":
            now = self._next_iso()
            rid = body.get("id") or str(uuid4())
            row = {
                **body,
                "id": rid,
                owner_col: uid,
                "created_at": now,
                "updated_at": now,
            }
            if bucket is self.documents:
                row.setdefault("error_message", None)
                row.setdefault("page_count", 1)
            bucket[rid] = row
            return httpx.Response(201, json=[row])
        if method == "PATCH":
            if not owned:
                return httpx.Response(200, json=[])
            for row in owned:
                row.update(body)
                row["updated_at"] = self._next_iso()
            return httpx.Response(200, json=owned)
        if method == "DELETE":
            deleted = []
            for row in owned:
                bucket.pop(row["id"], None)
                if bucket is self.documents:
                    for cid in [k for k, c in self.document_chunks.items() if c["document_id"] == row["id"]]:
                        self.document_chunks.pop(cid, None)
                    deleted.append({"id": row["id"], "storage_path": row.get("storage_path")})
                elif bucket is self.conversations:
                    for mid in [k for k, m in self.messages.items() if m["conversation_id"] == row["id"]]:
                        self.messages.pop(mid, None)
                    deleted.append({"id": row["id"]})
                else:
                    deleted.append({"id": row["id"]})
            return httpx.Response(200, json=deleted)
        return httpx.Response(405)

    def _handle_messages(
        self,
        uid: str,
        method: str,
        params: dict[str, list[str]],
        body: Any,
    ) -> httpx.Response:
        owned = [
            m
            for m in self.messages.values()
            if m["user_id"] == uid
            and m["conversation_id"] in self.conversations
            and self.conversations[m["conversation_id"]]["user_id"] == uid
        ]
        for col in ("id", "conversation_id"):
            val = params.get(col, [None])[0]
            if val and val.startswith("eq."):
                target = val[3:]
                owned = [m for m in owned if m[col] == target]
        created_gte = params.get("created_at", [None])[0]
        if created_gte and created_gte.startswith("gte."):
            cutoff = created_gte[4:]
            owned = [m for m in owned if m["created_at"] >= cutoff]

        if method == "GET":
            owned.sort(key=lambda m: m["created_at"])
            return httpx.Response(200, json=owned)
        if method == "POST":
            cid = body["conversation_id"]
            if cid not in self.conversations or self.conversations[cid]["user_id"] != uid:
                return httpx.Response(403, json={"message": "RLS violation"})
            now = self._next_iso()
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
            self.conversations[cid]["updated_at"] = now
            return httpx.Response(201, json=[row])
        if method == "PATCH":
            if not owned:
                return httpx.Response(200, json=[])
            for row in owned:
                row.update(body)
                row["updated_at"] = self._next_iso()
            return httpx.Response(200, json=owned)
        if method == "DELETE":
            deleted = []
            for row in owned:
                self.messages.pop(row["id"], None)
                deleted.append({"id": row["id"]})
            return httpx.Response(200, json=deleted)
        return httpx.Response(405)

    def _handle_chunks(
        self,
        uid: str,
        method: str,
        params: dict[str, list[str]],
        body: Any,
    ) -> httpx.Response:
        owned = [c for c in self.document_chunks.values() if c["user_id"] == uid]
        if method == "POST":
            items = body if isinstance(body, list) else [body]
            created = []
            for item in items:
                now = self._next_iso()
                cid = str(uuid4())
                row = {**item, "id": cid, "user_id": uid, "created_at": now, "updated_at": now}
                self.document_chunks[cid] = row
                created.append(row)
            return httpx.Response(201, json=created)
        if method == "DELETE":
            deleted = []
            for row in owned:
                self.document_chunks.pop(row["id"], None)
                deleted.append({"id": row["id"]})
            return httpx.Response(200, json=deleted)
        return httpx.Response(200, json=owned)

    def _handle_feedback(
        self,
        uid: str,
        method: str,
        params: dict[str, list[str]],
        body: Any,
    ) -> httpx.Response:
        owned = [f for f in self.feedback.values() if f["user_id"] == uid]
        if method == "GET":
            msg_filter = params.get("message_id", [None])[0]
            if msg_filter and msg_filter.startswith("eq."):
                owned = [f for f in owned if f["message_id"] == msg_filter[3:]]
            return httpx.Response(200, json=owned)
        if method == "POST":
            now = self._next_iso()
            existing = next(
                (f for f in self.feedback.values() if f["user_id"] == uid and f["message_id"] == body["message_id"]),
                None,
            )
            if existing:
                existing["rating"] = body["rating"]
                existing["comment"] = body.get("comment")
                existing["updated_at"] = now
                return httpx.Response(200, json=[existing])
            fid = str(uuid4())
            row = {
                "id": fid,
                "message_id": body["message_id"],
                "user_id": uid,
                "rating": body["rating"],
                "comment": body.get("comment"),
                "created_at": now,
                "updated_at": now,
            }
            self.feedback[fid] = row
            return httpx.Response(201, json=[row])
        if method == "DELETE":
            deleted = []
            for row in owned:
                self.feedback.pop(row["id"], None)
                deleted.append({"id": row["id"]})
            return httpx.Response(200, json=deleted)
        return httpx.Response(405)

    def handle_storage(self, request: httpx.Request) -> httpx.Response:
        uid = self._decode_uid(request.headers.get("authorization"))
        if not uid:
            return httpx.Response(401, json={"message": "Unauthorized"})
        path = request.url.path.split("/storage/v1/object/", 1)[-1]
        bucket, obj_path = path.split("/", 1)
        method = request.method.upper()
        if method == "POST":
            if not obj_path.startswith(f"{uid}/"):
                return httpx.Response(403, json={"message": "Storage RLS denied"})
            self.storage_objects[(bucket, obj_path)] = (
                bytes(request.content),
                request.headers.get("content-type", "application/octet-stream"),
            )
            return httpx.Response(200, json={"Key": f"{bucket}/{obj_path}"})
        if method == "DELETE":
            self.storage_objects.pop((bucket, obj_path), None)
            return httpx.Response(200, json={"message": "deleted"})
        return httpx.Response(404)


def _make_wave2_app(
    db: Wave2MockSupabase,
    *,
    llm_handler: Any = None,
    embedding_models: FakeEmbeddingModels | None = None,
    **overrides: Any,
):
    rate_limiter.reset()
    defaults: dict[str, Any] = {
        "supabase_url": "https://mock.supabase.co",
        "supabase_anon_key": "mock-anon-key",
        "supabase_jwt_secret": TEST_JWT_SECRET,
        "llm_provider": "openai",
        "llm_base_url": "https://mock-llm.local/v1",
        "llm_api_key": "sk-test-llm",
        "llm_default_model": "gpt-4o-mini",
        "llm_available_models": "gpt-4o-mini,gpt-4o",
        "embedding_api_key": "AQ.test-embedding-key",
        "embedding_model": "gemini-embedding-001",
        "embedding_dimensions": 1536,
        "rate_limit_chat_per_minute": 60,
        "rate_limit_upload_per_minute": 60,
    }
    defaults.update(overrides)
    cfg = Settings(_env_file=None, **defaults)

    def _default_llm(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=sse_bytes(["Wave 2 ", "answer."]),
        )

    handler = llm_handler or _default_llm

    def _transport(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url.startswith("https://mock.supabase.co/rest/v1/"):
            return db.handle_rest(request)
        if url.startswith("https://mock.supabase.co/storage/v1/"):
            return db.handle_storage(request)
        if "/chat/completions" in url:
            return handler(request)
        return httpx.Response(404, json={"error": f"Unexpected URL {url}"})

    client = httpx.AsyncClient(transport=httpx.MockTransport(_transport))
    app = create_app(settings=cfg, http_client=client)
    app.state.embedding_client_factory = _fake_embedding_factory(embedding_models or FakeEmbeddingModels())
    return app, client


def test_cors_wildcard_guard_rejects_star_with_credentials() -> None:
    """create_app refuses CORS_ORIGINS='*' (alone or in list) when allow_credentials=True."""
    with pytest.raises(ValueError, match="CORS_ORIGINS"):
        create_app(settings=Settings(_env_file=None, cors_origins="*"))

    with pytest.raises(ValueError, match="CORS_ORIGINS"):
        create_app(settings=Settings(_env_file=None, cors_origins="https://app.example.com, *"))

    safe_app = create_app(settings=Settings(_env_file=None, cors_origins="https://app.example.com"))
    paths = set(safe_app.openapi()["paths"].keys())
    assert "/api/memories" in paths
    assert "/api/documents" in paths
    assert "/api/feedback" in paths
    assert "/api/account/export" in paths
    assert "/api/account" in paths
    assert "/api/chat/edit" in paths


@pytest.mark.asyncio
async def test_mounted_wave1_routers_memories_documents_feedback_account() -> None:
    """All Wave 1 routers are mounted in create_app and work end-to-end under caller-JWT RLS."""
    db = Wave2MockSupabase()
    app, client = _make_wave2_app(
        db,
        feature_memory=True,
        feature_documents=True,
        feature_feedback=True,
        feature_export=True,
    )
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        # 1. Memories CRUD
        mem_res = await api.post(
            "/api/memories",
            json={"content": "User likes concise Python examples.", "category": "preference"},
            headers=headers,
        )
        assert mem_res.status_code == 201
        mem_id = mem_res.json()["id"]
        assert len((await api.get("/api/memories", headers=headers)).json()) == 1
        assert (
            await api.patch(f"/api/memories/{mem_id}", json={"content": "User loves typed Python."}, headers=headers)
        ).status_code == 200

        # 2. Documents upload + list + search + delete
        doc_res = await api.post(
            "/api/documents",
            files={"file": ("notes.txt", b"FastAPI supports async streaming SSE responses cleanly.", "text/plain")},
            headers=headers,
        )
        assert doc_res.status_code == 201
        doc_id = doc_res.json()["id"]
        assert doc_res.json()["status"] == "ready"
        assert len((await api.get("/api/documents", headers=headers)).json()) == 1
        search_res = await api.post("/api/documents/search", json={"query": "SSE streaming"}, headers=headers)
        assert search_res.status_code == 200
        assert len(search_res.json()["citations"]) == 1

        # 3. Chat turn creates conversation + messages so feedback has a valid owned message_id
        chat_res = await api.post("/api/chat/stream", json={"content": "Hi there"}, headers=headers)
        assert chat_res.status_code == 200
        events = _parse_sse(chat_res.text)
        asst_id = next(p["message"]["id"] for name, p in events if name == "done")

        # 4. Feedback POST/GET
        fb_res = await api.post(
            "/api/feedback",
            json={"message_id": asst_id, "rating": "up", "comment": "Helpful!"},
            headers=headers,
        )
        assert fb_res.status_code == 200
        assert fb_res.json()["rating"] == 1
        assert len((await api.get("/api/feedback", headers=headers)).json()) == 1

        # 5. Account export JSON & Markdown
        exp_json = await api.get("/api/account/export", params={"format": "json"}, headers=headers)
        assert exp_json.status_code == 200
        exp_data = exp_json.json()
        assert exp_data["user_id"] == USER_A_ID
        assert len(exp_data["memories"]) == 1
        assert len(exp_data["feedback"]) == 1
        exp_md = await api.get("/api/account/export", params={"format": "markdown"}, headers=headers)
        assert exp_md.status_code == 200
        assert "# Z Chatbot Account Data Export" in exp_md.text

        # 6. Delete document & memory cleanup, then DELETE /api/account
        assert (await api.delete(f"/api/documents/{doc_id}", headers=headers)).status_code == 204
        assert (await api.delete(f"/api/memories/{mem_id}", headers=headers)).status_code == 204
        del_res = await api.delete("/api/account", headers=headers)
        assert del_res.status_code == 200
        assert del_res.json()["status"] == "data_deleted"
        assert del_res.json()["auth_user_deleted"] is False

    await client.aclose()


@pytest.mark.asyncio
async def test_settings_persists_new_wave2_preferences_in_jsonb() -> None:
    """GET/PATCH /api/settings persists memory_enabled, auto_speak, preferred_language, and voice sliders."""
    db = Wave2MockSupabase()
    app, client = _make_wave2_app(db)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        defaults = (await api.get("/api/settings", headers=headers)).json()
        assert defaults["memory_enabled"] is True
        assert defaults["auto_speak"] is False
        assert defaults["preferred_language"] == "auto"
        assert defaults["voice_stability"] == pytest.approx(0.55)
        assert defaults["voice_style"] == pytest.approx(0.10)
        assert defaults["voice_similarity_boost"] == pytest.approx(0.80)

        patched = await api.patch(
            "/api/settings",
            json={
                "memory_enabled": False,
                "auto_speak": True,
                "preferred_language": "Tamil",
                "voice_stability": 0.72,
                "voice_style": 0.25,
                "voice_similarity_boost": 0.91,
            },
            headers=headers,
        )
        assert patched.status_code == 200
        body = patched.json()
        assert body["memory_enabled"] is False
        assert body["auto_speak"] is True
        assert body["preferred_language"] == "tamil"
        assert body["voice_stability"] == pytest.approx(0.72)
        assert body["voice_style"] == pytest.approx(0.25)
        assert body["voice_similarity_boost"] == pytest.approx(0.91)

        stored = db.profiles[USER_A_ID]["settings"]
        assert stored["memory_enabled"] is False
        assert stored["auto_speak"] is True
        assert stored["preferred_language"] == "tamil"
        assert stored["voice_stability"] == pytest.approx(0.72)
        assert stored["voice_style"] == pytest.approx(0.25)
        assert stored["voice_similarity_boost"] == pytest.approx(0.91)

        assert (await api.patch("/api/settings", json={"voice_stability": 1.5}, headers=headers)).status_code == 422
        assert (await api.patch("/api/settings", json={"voice_style": -0.1}, headers=headers)).status_code == 422
        assert (
            await api.patch("/api/settings", json={"voice_similarity_boost": 1.01}, headers=headers)
        ).status_code == 422
        assert (
            await api.patch("/api/settings", json={"preferred_language": "invalidlang"}, headers=headers)
        ).status_code == 422

    await client.aclose()


@pytest.mark.asyncio
async def test_chat_injects_memory_and_rag_context_with_citations_and_respects_toggle() -> None:
    """SSE chat injects memory & RAG context blocks, emits document_citations, and skips memory when disabled."""
    db = Wave2MockSupabase()
    captured_payloads: list[dict[str, Any]] = []

    def _capture_llm(request: httpx.Request) -> httpx.Response:
        captured_payloads.append(json.loads(request.content.decode("utf-8")))
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=sse_bytes(["According to your guide [handbook.pdf, p. 2], rate limit is 60/min."]),
        )

    emb_models = FakeEmbeddingModels()
    app, client = _make_wave2_app(
        db,
        llm_handler=_capture_llm,
        embedding_models=emb_models,
        feature_memory=True,
        feature_documents=True,
    )
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    # Seed one memory and one ready document + chunk for USER_A
    db.user_memories["mem-1"] = {
        "id": "mem-1",
        "user_id": USER_A_ID,
        "content": "Prefers Python FastAPI examples.",
        "category": "preference",
        "created_at": datetime.now(timezone.utc).isoformat(),
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    db.documents["doc-1"] = {
        "id": "doc-1",
        "user_id": USER_A_ID,
        "name": "handbook.pdf",
        "mime_type": "application/pdf",
        "size_bytes": 1234,
        "storage_path": f"{USER_A_ID}/doc-1/handbook.pdf",
        "status": "ready",
        "error_message": None,
        "page_count": 2,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    db.document_chunks["chunk-1"] = {
        "id": "chunk-1",
        "document_id": "doc-1",
        "user_id": USER_A_ID,
        "page": 2,
        "chunk_index": 0,
        "text": "API rate limit is 60 requests per minute.",
    }

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        res1 = await api.post("/api/chat/stream", json={"content": "What is our API rate limit?"}, headers=headers)
        assert res1.status_code == 200
        events1 = _parse_sse(res1.text)
        sys_prompt_1 = captured_payloads[0]["messages"][0]["content"]
        assert "<user_memories>" in sys_prompt_1
        assert "Prefers Python FastAPI examples." in sys_prompt_1
        assert "<document_excerpts>" in sys_prompt_1
        assert "[handbook.pdf, p. 2]" in sys_prompt_1
        assert "API rate limit is 60 requests per minute." in sys_prompt_1

        cit_events = [p for name, p in events1 if name == "document_citations"]
        assert len(cit_events) == 1
        assert cit_events[0]["citations"][0]["document_name"] == "handbook.pdf"
        assert cit_events[0]["citations"][0]["page"] == 2

        done_msg = next(p["message"] for name, p in events1 if name == "done")
        assert done_msg["metadata"]["document_citations"][0]["label"] == "[handbook.pdf, p. 2]"

        # Disable memory via settings -> RAG still runs, memories are NOT injected
        assert (await api.patch("/api/settings", json={"memory_enabled": False}, headers=headers)).status_code == 200
        res2 = await api.post("/api/chat/stream", json={"content": "Repeat rate limit"}, headers=headers)
        assert res2.status_code == 200
        sys_prompt_2 = captured_payloads[1]["messages"][0]["content"]
        assert "<user_memories>" not in sys_prompt_2
        assert "<document_excerpts>" in sys_prompt_2

    await client.aclose()


@pytest.mark.asyncio
async def test_chat_survives_embedding_failures_gracefully() -> None:
    """When embedding generation fails, SSE chat still completes cleanly without breaking."""
    db = Wave2MockSupabase()
    failing_emb = FakeEmbeddingModels(side_effect=RuntimeError("simulated embedding outage"))
    app, client = _make_wave2_app(
        db,
        embedding_models=failing_emb,
        feature_memory=True,
        feature_documents=True,
    )
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    db.documents["doc-1"] = {
        "id": "doc-1",
        "user_id": USER_A_ID,
        "name": "guide.txt",
        "mime_type": "text/plain",
        "size_bytes": 100,
        "storage_path": f"{USER_A_ID}/doc-1/guide.txt",
        "status": "ready",
        "error_message": None,
        "page_count": 1,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        res = await api.post("/api/chat/stream", json={"content": "Tell me a joke"}, headers=headers)
        assert res.status_code == 200
        events = _parse_sse(res.text)
        assert not any(name == "error" for name, _ in events)
        assert not any(name == "document_citations" for name, _ in events)
        done = next(p for name, p in events if name == "done")
        assert done["status"] == "completed"
        assert done["message"]["content"] == "Wave 2 answer."

    await client.aclose()


@pytest.mark.asyncio
async def test_edit_user_message_updates_in_place_and_truncates_subsequent_turns() -> None:
    """POST /api/chat/edit updates target user message, removes later turns, and streams fresh answer."""
    db = Wave2MockSupabase()
    captured_payloads: list[dict[str, Any]] = []

    def _capture_llm(request: httpx.Request) -> httpx.Response:
        captured_payloads.append(json.loads(request.content.decode("utf-8")))
        idx = len(captured_payloads)
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=sse_bytes([f"Reply #{idx}"]),
        )

    app, client = _make_wave2_app(db, llm_handler=_capture_llm)
    headers_a = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}
    headers_b = {"Authorization": f"Bearer {make_jwt(USER_B_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        # Turn 1
        t1 = _parse_sse(
            (await api.post("/api/chat/stream", json={"content": "Original Q1"}, headers=headers_a)).text
        )
        conv_id = next(p["conversation"]["id"] for name, p in t1 if name == "meta")
        u1_id = next(p["user_message"]["id"] for name, p in t1 if name == "meta")
        a1_id = next(p["message"]["id"] for name, p in t1 if name == "done")

        # Turn 2
        t2 = _parse_sse(
            (
                await api.post(
                    "/api/chat/stream",
                    json={"conversation_id": conv_id, "content": "Followup Q2"},
                    headers=headers_a,
                )
            ).text
        )
        u2_id = next(p["user_message"]["id"] for name, p in t2 if name == "meta")
        a2_id = next(p["message"]["id"] for name, p in t2 if name == "done")

        # Cannot edit an assistant message
        bad_role = await api.post(
            "/api/chat/edit",
            json={"conversation_id": conv_id, "message_id": a1_id, "content": "Illegal edit"},
            headers=headers_a,
        )
        assert bad_role.status_code == 400
        assert bad_role.json()["error"]["code"] == "invalid_edit_target"

        # Another user cannot edit Alice's message (RLS 404)
        other_user = await api.post(
            "/api/chat/edit",
            json={"conversation_id": conv_id, "message_id": u1_id, "content": "Hijack"},
            headers=headers_b,
        )
        assert other_user.status_code == 404

        # Blank content rejected
        blank = await api.post(
            "/api/chat/edit",
            json={"conversation_id": conv_id, "message_id": u1_id, "content": "   "},
            headers=headers_a,
        )
        assert blank.status_code == 422

        # Valid edit of u1 -> truncates a1, u2, a2 and regenerates Reply #3
        edit_res = await api.post(
            "/api/chat/edit",
            json={"conversation_id": conv_id, "message_id": u1_id, "content": "Edited Q1"},
            headers=headers_a,
        )
        assert edit_res.status_code == 200
        edit_events = _parse_sse(edit_res.text)
        edited_meta = next(p for name, p in edit_events if name == "meta")
        assert edited_meta["user_message"]["id"] == u1_id
        assert edited_meta["user_message"]["content"] == "Edited Q1"
        edited_done = next(p for name, p in edit_events if name == "done")
        assert edited_done["message"]["content"] == "Reply #3"

        # Verify LLM only saw the edited prompt (old turns truncated)
        sent_messages = captured_payloads[-1]["messages"]
        non_sys = [m for m in sent_messages if m["role"] != "system"]
        assert non_sys == [{"role": "user", "content": "Edited Q1"}]

        # Verify DB state has only [edited u1, new a3]
        conv_detail = (await api.get(f"/api/conversations/{conv_id}", headers=headers_a)).json()
        remaining_ids = [m["id"] for m in conv_detail["messages"]]
        assert u1_id in remaining_ids
        assert a1_id not in remaining_ids
        assert u2_id not in remaining_ids
        assert a2_id not in remaining_ids
        assert len(remaining_ids) == 2

    await client.aclose()
