from __future__ import annotations

import json
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any, Literal

from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import BaseModel

from app.auth.dependencies import AuthenticatedUser, get_current_user
from app.config import Settings, get_settings
from app.db.supabase_client import SupabaseUserDB
from app.middleware.rate_limit import rate_limiter

router = APIRouter(prefix="/api/account", tags=["account"])

_EXPORT_PAGE_SIZE = 500
_EXPORT_MAX_PAGES = 20

# Deletion order respects foreign-key dependencies using strictly caller-JWT RLS access.
_ACCOUNT_DELETE_TABLES: tuple[tuple[str, str], ...] = (
    ("feedback", "user_id"),
    ("document_chunks", "user_id"),
    ("documents", "user_id"),
    ("user_memories", "user_id"),
    ("generated_images", "user_id"),
    ("messages", "user_id"),
    ("conversations", "user_id"),
    ("profiles", "id"),
)


class AccountDeleteResponse(BaseModel):
    """Result summary for caller-JWT deletion of user-owned application data."""

    status: Literal["data_deleted"] = "data_deleted"
    user_id: str
    deleted_counts: dict[str, int]
    auth_user_deleted: bool = False
    message: str


def _get_db(request: Request, settings: Settings = Depends(get_settings)) -> SupabaseUserDB:
    return SupabaseUserDB(settings=settings, http_client=request.app.state.http_client)


async def _fetch_all_user_rows(
    db: SupabaseUserDB,
    user: AuthenticatedUser,
    table: str,
    *,
    select: str,
    order: str,
    filter_column: str = "user_id",
) -> list[dict[str, Any]]:
    collected: list[dict[str, Any]] = []
    for page in range(_EXPORT_MAX_PAGES):
        rows = await db._request(
            "GET",
            table,
            user,
            params={
                filter_column: f"eq.{user.id}",
                "select": select,
                "order": order,
                "limit": str(_EXPORT_PAGE_SIZE),
                "offset": str(page * _EXPORT_PAGE_SIZE),
            },
        )
        batch = list(rows or [])
        if not batch:
            break
        collected.extend(batch)
        if len(batch) < _EXPORT_PAGE_SIZE:
            break
    return collected


def _render_markdown_export(payload: dict[str, Any]) -> str:
    """Format an authenticated user's account export as clean, portable Markdown."""
    lines: list[str] = [
        "# Z Chatbot Account Data Export",
        "",
        f"- **Exported At:** {payload['exported_at']}",
        f"- **User ID:** `{payload['user_id']}`",
        "",
        "## Profile",
        "",
    ]

    profile = payload.get("profile")
    if isinstance(profile, dict) and profile:
        display_name = profile.get("display_name") or "—"
        email = profile.get("email") or "—"
        theme = profile.get("theme") or "system"
        lines.extend(
            [
                f"- **Display Name:** {display_name}",
                f"- **Email:** {email}",
                f"- **Theme:** {theme}",
            ]
        )
    else:
        lines.append("_No profile record found._")

    memories = payload.get("memories") or []
    lines.extend(["", f"## Memories ({len(memories)})", ""])
    if memories:
        for mem in memories:
            cat = mem.get("category") or "general"
            content = str(mem.get("content") or "").replace("\n", " ").strip()
            lines.append(f"- **[{cat}]** {content}")
    else:
        lines.append("_No saved memories._")

    conversations = payload.get("conversations") or []
    messages = payload.get("messages") or []
    messages_by_conv: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for msg in messages:
        cid = str(msg.get("conversation_id") or "")
        messages_by_conv[cid].append(msg)

    lines.extend(["", f"## Conversations ({len(conversations)})", ""])
    if conversations:
        for conv in conversations:
            cid = str(conv.get("id") or "")
            title = conv.get("title") or "Untitled Chat"
            created = conv.get("created_at") or ""
            lines.extend([f"### {title}", f"_ID: `{cid}` | Created: {created}_", ""])
            conv_msgs = messages_by_conv.get(cid, [])
            if not conv_msgs:
                lines.append("_No messages in this conversation._")
                lines.append("")
                continue
            for msg in conv_msgs:
                role = str(msg.get("role") or "unknown").capitalize()
                status_val = msg.get("status") or "completed"
                model_val = msg.get("model")
                meta_suffix = f" ({model_val}, {status_val})" if model_val else f" ({status_val})"
                lines.append(f"**{role}**{meta_suffix}:")
                lines.append("")
                lines.append(str(msg.get("content") or ""))
                lines.append("")
    else:
        lines.append("_No conversations found._")

    feedback = payload.get("feedback") or []
    lines.extend(["", f"## Feedback ({len(feedback)})", ""])
    if feedback:
        for item in feedback:
            rating = item.get("rating")
            label = "Up (1)" if rating == 1 else "Down (-1)"
            msg_id = item.get("message_id") or ""
            comment = item.get("comment")
            entry = f"- Message `{msg_id}`: **{label}**"
            if comment:
                entry += f" — {str(comment).replace(chr(10), ' ').strip()}"
            lines.append(entry)
    else:
        lines.append("_No feedback entries._")

    lines.append("")
    return "\n".join(lines)


@router.get("/export")
async def export_account_data(
    format: Literal["json", "markdown"] = Query(default="json", description="Export format: json or markdown"),
    user: AuthenticatedUser = Depends(get_current_user),
    db: SupabaseUserDB = Depends(_get_db),
) -> Response:
    """Export the authenticated user's profile, conversations, messages, memories, and feedback."""
    rate_limiter.check(f"account_export:user:{user.id}", 10)

    profile_rows = await db._request(
        "GET",
        "profiles",
        user,
        params={
            "id": f"eq.{user.id}",
            "select": "id,email,display_name,avatar_url,theme,settings,created_at,updated_at",
            "limit": "1",
        },
    )
    conversations = await _fetch_all_user_rows(
        db,
        user,
        "conversations",
        select="id,user_id,title,created_at,updated_at",
        order="updated_at.desc",
    )
    messages = await _fetch_all_user_rows(
        db,
        user,
        "messages",
        select="id,conversation_id,user_id,role,content,status,model,metadata,created_at,updated_at",
        order="created_at.asc",
    )
    memories = await _fetch_all_user_rows(
        db,
        user,
        "user_memories",
        select="id,user_id,content,category,created_at,updated_at",
        order="created_at.desc",
    )
    feedback = await _fetch_all_user_rows(
        db,
        user,
        "feedback",
        select="id,message_id,user_id,rating,comment,created_at,updated_at",
        order="created_at.desc",
    )

    payload: dict[str, Any] = {
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "user_id": user.id,
        "profile": profile_rows[0] if profile_rows else None,
        "conversations": conversations,
        "messages": messages,
        "memories": memories,
        "feedback": feedback,
    }

    base_headers = {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
    }

    if format == "markdown":
        md_content = _render_markdown_export(payload)
        return Response(
            content=md_content,
            media_type="text/markdown; charset=utf-8",
            headers={
                **base_headers,
                "Content-Disposition": 'attachment; filename="z-chatbot-export.md"',
            },
        )

    return Response(
        content=json.dumps(payload, indent=2, ensure_ascii=False),
        media_type="application/json",
        headers={
            **base_headers,
            "Content-Disposition": 'attachment; filename="z-chatbot-export.json"',
        },
    )


@router.delete("", response_model=AccountDeleteResponse)
async def delete_account_data(
    response: Response,
    user: AuthenticatedUser = Depends(get_current_user),
    db: SupabaseUserDB = Depends(_get_db),
) -> AccountDeleteResponse:
    """Delete all user-owned application rows using strictly the caller's JWT (RLS-enforced).

    Note: Removing the underlying `auth.users` identity record cannot be done safely with
    a caller JWT alone; it requires the Supabase Admin API/Dashboard or user self-service.
    """
    rate_limiter.check(f"account_delete:user:{user.id}", 5)

    deleted_counts: dict[str, int] = {}
    for table, filter_column in _ACCOUNT_DELETE_TABLES:
        rows = await db._request(
            "DELETE",
            table,
            user,
            params={filter_column: f"eq.{user.id}", "select": "id"},
            prefer="return=representation",
        )
        deleted_counts[table] = len(rows) if isinstance(rows, list) else 0

    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return AccountDeleteResponse(
        status="data_deleted",
        user_id=user.id,
        deleted_counts=deleted_counts,
        auth_user_deleted=False,
        message=(
            "All user-owned application data (feedback, documents, memories, images, "
            "messages, conversations, and profile) has been deleted under your session. "
            "Permanent removal of the auth.users authentication record requires the "
            "Supabase Admin API/Dashboard or user self-service."
        ),
    )
