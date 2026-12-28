from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, Field, field_validator

from app.auth.dependencies import AuthenticatedUser, get_current_user
from app.config import Settings, get_settings
from app.db.supabase_client import SupabaseUserDB
from app.middleware.errors import AppError
from app.middleware.rate_limit import rate_limiter

router = APIRouter(prefix="/api/feedback", tags=["feedback"])

_FEEDBACK_SELECT = "id,message_id,user_id,rating,comment,created_at,updated_at"


class FeedbackCreateRequest(BaseModel):
    """Create or update thumbs-up / thumbs-down feedback on a user-owned message."""

    message_id: UUID
    rating: Literal[-1, 1]
    comment: str | None = Field(default=None, max_length=1000)

    @field_validator("rating", mode="before")
    @classmethod
    def normalize_rating(cls, value: Any) -> int:
        if isinstance(value, bool):
            raise ValueError("Rating must be 1, -1, 'up', or 'down'.")
        if isinstance(value, int) and value in {-1, 1}:
            return value
        if isinstance(value, str):
            cleaned = value.strip().lower()
            if cleaned in {"up", "1", "+1", "thumbs_up"}:
                return 1
            if cleaned in {"down", "-1", "thumbs_down"}:
                return -1
        raise ValueError("Rating must be 1, -1, 'up', or 'down'.")

    @field_validator("comment")
    @classmethod
    def normalize_comment(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


class FeedbackResponse(BaseModel):
    """Persisted message feedback entry."""

    id: UUID
    message_id: UUID
    user_id: UUID
    rating: Literal[-1, 1]
    comment: str | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None


def _get_db(request: Request, settings: Settings = Depends(get_settings)) -> SupabaseUserDB:
    return SupabaseUserDB(settings=settings, http_client=request.app.state.http_client)


@router.post("", response_model=FeedbackResponse)
async def submit_feedback(
    body: FeedbackCreateRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    db: SupabaseUserDB = Depends(_get_db),
) -> FeedbackResponse:
    """Create or update feedback for a message owned by the authenticated user."""
    rate_limiter.check(f"feedback:user:{user.id}", 60)
    message_id = str(body.message_id)

    # Explicit ownership check using caller JWT (RLS-enforced) before writing feedback.
    owned_messages = await db._request(
        "GET",
        "messages",
        user,
        params={
            "id": f"eq.{message_id}",
            "user_id": f"eq.{user.id}",
            "select": "id,user_id,conversation_id,role",
            "limit": "1",
        },
    )
    if not owned_messages:
        raise AppError(status_code=404, code="not_found", message="Message not found.")

    rows = await db._request(
        "POST",
        "feedback",
        user,
        params={"on_conflict": "message_id,user_id", "select": _FEEDBACK_SELECT},
        json_body={
            "message_id": message_id,
            "user_id": user.id,
            "rating": body.rating,
            "comment": body.comment,
        },
        prefer="resolution=merge-duplicates,return=representation",
    )
    if not rows:
        raise AppError(status_code=500, code="feedback_save_failed", message="Could not save feedback.")
    return FeedbackResponse(**rows[0])


@router.get("", response_model=list[FeedbackResponse])
async def list_feedback(
    message_id: UUID | None = Query(default=None, description="Optional message ID filter"),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: AuthenticatedUser = Depends(get_current_user),
    db: SupabaseUserDB = Depends(_get_db),
) -> list[FeedbackResponse]:
    """List feedback entries submitted by the authenticated user."""
    params: dict[str, str] = {
        "user_id": f"eq.{user.id}",
        "select": _FEEDBACK_SELECT,
        "order": "created_at.desc",
        "limit": str(limit),
        "offset": str(offset),
    }
    if message_id is not None:
        params["message_id"] = f"eq.{message_id}"

    rows = await db._request("GET", "feedback", user, params=params)
    return [FeedbackResponse(**row) for row in (rows or [])]
