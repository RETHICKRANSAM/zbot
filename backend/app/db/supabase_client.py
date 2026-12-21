from __future__ import annotations

import copy
import json
import logging
import time
from collections import OrderedDict
from typing import Any
from weakref import WeakKeyDictionary

import httpx

from app.auth.dependencies import AuthenticatedUser
from app.config import Settings
from app.middleware.errors import AppError

logger = logging.getLogger("zchatbot.db")

_PROFILE_CACHE_TTL_SECONDS = 60.0
_PROFILE_CACHE_MAX_ENTRIES = 256
_PROFILE_CACHES: WeakKeyDictionary[httpx.AsyncClient, OrderedDict[str, tuple[float, dict[str, Any]]]] = (
    WeakKeyDictionary()
)


def _client_profile_cache(http_client: httpx.AsyncClient) -> OrderedDict[str, tuple[float, dict[str, Any]]] | None:
    try:
        cache = _PROFILE_CACHES.get(http_client)
        if cache is None:
            cache = OrderedDict()
            _PROFILE_CACHES[http_client] = cache
        return cache
    except TypeError:
        return None


def _profile_needs_oauth_sync(existing: dict[str, Any], user: AuthenticatedUser) -> bool:
    if user.email and existing.get("email") != user.email:
        return True
    email_prefix = user.email.split("@")[0] if user.email else None
    if user.full_name and (not existing.get("display_name") or existing.get("display_name") == email_prefix):
        return True
    if user.avatar_url and not existing.get("avatar_url"):
        return True
    return False


def _get_cached_profile(http_client: httpx.AsyncClient, user: AuthenticatedUser) -> dict[str, Any] | None:
    cache = _client_profile_cache(http_client)
    if cache is None:
        return None
    entry = cache.get(user.id)
    if entry is None:
        return None
    expires_at, row = entry
    if time.monotonic() >= expires_at:
        cache.pop(user.id, None)
        return None
    if _profile_needs_oauth_sync(row, user):
        return None
    cache.move_to_end(user.id)
    return copy.deepcopy(row)


def _put_cached_profile(http_client: httpx.AsyncClient, user_id: str, row: dict[str, Any]) -> None:
    cache = _client_profile_cache(http_client)
    if cache is None:
        return
    cache[user_id] = (time.monotonic() + _PROFILE_CACHE_TTL_SECONDS, copy.deepcopy(row))
    cache.move_to_end(user_id)
    while len(cache) > _PROFILE_CACHE_MAX_ENTRIES:
        cache.popitem(last=False)


class SupabaseUserDB:
    """Async Supabase PostgREST client executing queries with the caller's JWT so RLS applies."""

    def __init__(self, settings: Settings, http_client: httpx.AsyncClient) -> None:
        self.base_url = settings.supabase_url.rstrip("/")
        self.anon_key = settings.supabase_anon_key
        self.http_client = http_client

    def _ensure_configured(self) -> None:
        if not self.base_url or not self.anon_key:
            raise AppError(
                status_code=500,
                code="database_not_configured",
                message="Supabase database connection is not configured on the server.",
            )

    def _headers(self, user: AuthenticatedUser, prefer: str | None = None) -> dict[str, str]:
        headers = {
            "apikey": self.anon_key,
            "Authorization": f"Bearer {user.access_token}",
            "Content-Type": "application/json",
        }
        if prefer:
            headers["Prefer"] = prefer
        return headers

    async def _request(
        self,
        method: str,
        table: str,
        user: AuthenticatedUser,
        *,
        params: dict[str, str] | None = None,
        json_body: dict[str, Any] | list[dict[str, Any]] | None = None,
        prefer: str | None = None,
    ) -> Any:
        self._ensure_configured()
        url = f"{self.base_url}/rest/v1/{table}"
        try:
            resp = await self.http_client.request(
                method,
                url,
                headers=self._headers(user, prefer=prefer),
                params=params,
                json=json_body,
                timeout=15.0,
            )
        except httpx.HTTPError as exc:
            logger.error("Supabase REST network failure on %s %s: %s", method, table, type(exc).__name__)
            raise AppError(
                status_code=503,
                code="database_unavailable",
                message="Database service is temporarily unavailable.",
            ) from exc

        if resp.status_code == 401:
            logger.warning("Supabase REST 401 on %s %s", method, table)
            raise AppError(status_code=401, code="invalid_token", message="Invalid or expired token.")
        if resp.status_code == 403:
            raise AppError(status_code=403, code="forbidden", message="You do not have access to this resource.")
        if resp.status_code >= 400:
            logger.error("Supabase REST error %s on %s %s", resp.status_code, method, table)
            raise AppError(
                status_code=502,
                code="database_error",
                message="Database operation failed.",
            )

        if not resp.content:
            return None
        return resp.json()

    # ------------------------------------------------------------------
    # Profiles & Settings
    # ------------------------------------------------------------------
    async def get_or_create_profile(self, user: AuthenticatedUser) -> dict[str, Any]:
        cached = _get_cached_profile(self.http_client, user)
        if cached is not None:
            return cached

        rows = await self._request(
            "GET",
            "profiles",
            user,
            params={"id": f"eq.{user.id}", "select": "*", "limit": "1"},
        )
        if rows:
            existing = rows[0]
            sync_updates: dict[str, Any] = {}
            if user.email and existing.get("email") != user.email:
                sync_updates["email"] = user.email
            email_prefix = user.email.split("@")[0] if user.email else None
            if user.full_name and (not existing.get("display_name") or existing.get("display_name") == email_prefix):
                sync_updates["display_name"] = user.full_name
            if user.avatar_url and not existing.get("avatar_url"):
                sync_updates["avatar_url"] = user.avatar_url
            if sync_updates:
                patched = await self._request(
                    "PATCH",
                    "profiles",
                    user,
                    params={"id": f"eq.{user.id}", "select": "*"},
                    json_body=sync_updates,
                    prefer="return=representation",
                )
                if patched:
                    _put_cached_profile(self.http_client, user.id, patched[0])
                    return patched[0]
            _put_cached_profile(self.http_client, user.id, existing)
            return existing

        default_name = user.full_name or (user.email.split("@")[0] if user.email else "User")
        created = await self._request(
            "POST",
            "profiles",
            user,
            params={"on_conflict": "id"},
            json_body={
                "id": user.id,
                "email": user.email,
                "display_name": default_name,
                "avatar_url": user.avatar_url,
                "theme": "system",
                "settings": {},
            },
            prefer="resolution=merge-duplicates,return=representation",
        )
        result = (
            created[0]
            if created
            else {
                "id": user.id,
                "email": user.email,
                "display_name": default_name,
                "avatar_url": user.avatar_url,
                "theme": "system",
                "settings": {},
            }
        )
        _put_cached_profile(self.http_client, user.id, result)
        return result

    async def update_profile(self, user: AuthenticatedUser, updates: dict[str, Any]) -> dict[str, Any]:
        await self.get_or_create_profile(user)
        rows = await self._request(
            "PATCH",
            "profiles",
            user,
            params={"id": f"eq.{user.id}", "select": "*"},
            json_body=updates,
            prefer="return=representation",
        )
        if not rows:
            raise AppError(status_code=404, code="not_found", message="Profile not found.")
        _put_cached_profile(self.http_client, user.id, rows[0])
        return rows[0]

    # ------------------------------------------------------------------
    # Conversations
    # ------------------------------------------------------------------
    async def list_conversations(
        self,
        user: AuthenticatedUser,
        search_query: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> list[dict[str, Any]]:
        params: dict[str, str] = {
            "user_id": f"eq.{user.id}",
            "select": "id,user_id,title,created_at,updated_at",
            "order": "updated_at.desc",
            "limit": str(limit),
            "offset": str(offset),
        }
        if search_query and search_query.strip():
            # Sanitize PostgREST pattern metacharacters before building ilike filter.
            safe_q = (
                search_query.strip()
                .replace("\\", "")
                .replace("*", "")
                .replace("%", "")
                .replace(",", " ")
            )
            if safe_q:
                params["title"] = f"ilike.*{safe_q}*"

        rows = await self._request("GET", "conversations", user, params=params)
        return rows or []

    async def create_conversation(self, user: AuthenticatedUser, title: str = "New Chat") -> dict[str, Any]:
        rows = await self._request(
            "POST",
            "conversations",
            user,
            json_body={"user_id": user.id, "title": title},
            prefer="return=representation",
        )
        if not rows:
            raise AppError(status_code=500, code="create_failed", message="Could not create conversation.")
        return rows[0]

    async def get_conversation(self, user: AuthenticatedUser, conversation_id: str) -> dict[str, Any]:
        rows = await self._request(
            "GET",
            "conversations",
            user,
            params={
                "id": f"eq.{conversation_id}",
                "user_id": f"eq.{user.id}",
                "select": "id,user_id,title,created_at,updated_at",
                "limit": "1",
            },
        )
        if not rows:
            raise AppError(status_code=404, code="not_found", message="Conversation not found.")
        return rows[0]

    async def update_conversation(
        self, user: AuthenticatedUser, conversation_id: str, updates: dict[str, Any]
    ) -> dict[str, Any]:
        rows = await self._request(
            "PATCH",
            "conversations",
            user,
            params={
                "id": f"eq.{conversation_id}",
                "user_id": f"eq.{user.id}",
                "select": "id,user_id,title,created_at,updated_at",
            },
            json_body=updates,
            prefer="return=representation",
        )
        if not rows:
            raise AppError(status_code=404, code="not_found", message="Conversation not found.")
        return rows[0]

    async def delete_conversation(self, user: AuthenticatedUser, conversation_id: str) -> None:
        rows = await self._request(
            "DELETE",
            "conversations",
            user,
            params={
                "id": f"eq.{conversation_id}",
                "user_id": f"eq.{user.id}",
                "select": "id",
            },
            prefer="return=representation",
        )
        if not rows:
            raise AppError(status_code=404, code="not_found", message="Conversation not found.")

    # ------------------------------------------------------------------
    # Messages
    # ------------------------------------------------------------------
    async def list_messages(
        self,
        user: AuthenticatedUser,
        conversation_id: str,
        limit: int = 200,
    ) -> list[dict[str, Any]]:
        # Fetch newest `limit` messages first so >200-message threads retain latest turns, then order chronologically.
        rows = await self._request(
            "GET",
            "messages",
            user,
            params={
                "conversation_id": f"eq.{conversation_id}",
                "user_id": f"eq.{user.id}",
                "select": "id,conversation_id,user_id,role,content,status,model,metadata,created_at,updated_at",
                "order": "created_at.desc",
                "limit": str(limit),
            },
        )
        result = list(rows or [])
        if len(result) > 1 and str(result[0].get("created_at") or "") > str(result[-1].get("created_at") or ""):
            result.reverse()
        if limit > 0 and len(result) > limit:
            result = result[-limit:]
        return result

    async def find_messages_by_client_message_id(
        self,
        user: AuthenticatedUser,
        client_message_id: str,
        conversation_id: str | None = None,
    ) -> list[dict[str, Any]]:
        """Look up existing messages tagged with metadata.client_message_id for idempotent retries."""
        params: dict[str, str] = {
            "user_id": f"eq.{user.id}",
            "select": "id,conversation_id,user_id,role,content,status,model,metadata,created_at,updated_at",
            "metadata": f"cs.{json.dumps({'client_message_id': client_message_id}, separators=(',', ':'))}",
            "order": "created_at.asc",
            "limit": "10",
        }
        if conversation_id:
            params["conversation_id"] = f"eq.{conversation_id}"
        rows = await self._request("GET", "messages", user, params=params)
        return [
            m
            for m in (rows or [])
            if isinstance(m.get("metadata"), dict) and m["metadata"].get("client_message_id") == client_message_id
        ]

    async def create_message(
        self,
        user: AuthenticatedUser,
        *,
        conversation_id: str,
        role: str,
        content: str,
        status: str = "completed",
        model: str | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        rows = await self._request(
            "POST",
            "messages",
            user,
            json_body={
                "conversation_id": conversation_id,
                "user_id": user.id,
                "role": role,
                "content": content,
                "status": status,
                "model": model,
                "metadata": metadata or {},
            },
            prefer="return=representation",
        )
        if not rows:
            raise AppError(status_code=500, code="create_failed", message="Could not save message.")
        return rows[0]

    async def update_message(
        self,
        user: AuthenticatedUser,
        message_id: str,
        updates: dict[str, Any],
    ) -> dict[str, Any]:
        rows = await self._request(
            "PATCH",
            "messages",
            user,
            params={
                "id": f"eq.{message_id}",
                "user_id": f"eq.{user.id}",
                "select": "id,conversation_id,user_id,role,content,status,model,metadata,created_at,updated_at",
            },
            json_body=updates,
            prefer="return=representation",
        )
        if not rows:
            raise AppError(status_code=404, code="not_found", message="Message not found.")
        return rows[0]

    async def delete_message(self, user: AuthenticatedUser, message_id: str) -> None:
        await self._request(
            "DELETE",
            "messages",
            user,
            params={"id": f"eq.{message_id}", "user_id": f"eq.{user.id}"},
        )

    async def delete_messages_from(
        self, user: AuthenticatedUser, conversation_id: str, created_at_iso: str
    ) -> None:
        await self._request(
            "DELETE",
            "messages",
            user,
            params={
                "conversation_id": f"eq.{conversation_id}",
                "user_id": f"eq.{user.id}",
                "created_at": f"gte.{created_at_iso}",
            },
        )
