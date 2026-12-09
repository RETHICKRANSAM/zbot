from __future__ import annotations

from fastapi import APIRouter, Depends

from app.auth.dependencies import AuthenticatedUser, get_current_user
from app.schemas.models import AuthUserResponse

router = APIRouter(prefix="/api/auth", tags=["auth"])


@router.get("/me", response_model=AuthUserResponse)
async def get_me(user: AuthenticatedUser = Depends(get_current_user)) -> AuthUserResponse:
    """Verify the current Supabase Bearer token and return authenticated user identity."""
    return AuthUserResponse(id=user.id, email=user.email)
