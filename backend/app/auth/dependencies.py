from __future__ import annotations

import logging
import time
from dataclasses import dataclass
from typing import Any

import httpx
import jwt
from fastapi import Depends, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt import InvalidTokenError

from app.config import Settings, get_settings
from app.middleware.errors import AppError

logger = logging.getLogger("zchatbot.auth")

bearer_scheme = HTTPBearer(auto_error=False)


@dataclass(frozen=True, repr=False)
class AuthenticatedUser:
    """Authenticated Supabase user extracted from verified JWT."""

    id: str
    email: str | None
    access_token: str
    full_name: str | None = None
    avatar_url: str | None = None

    def __repr__(self) -> str:
        return f"AuthenticatedUser(id={self.id!r})"


class _JWKSCache:
    """Short-lived cache for Supabase JWKS public keys."""

    def __init__(self, ttl_seconds: int = 600) -> None:
        self.ttl_seconds = ttl_seconds
        self._keys: dict[str, Any] = {}
        self._expires_at: float = 0.0

    async def get_signing_key(self, supabase_url: str, kid: str | None, http_client: httpx.AsyncClient) -> Any | None:
        now = time.monotonic()
        if now >= self._expires_at or (kid and kid not in self._keys):
            jwks_url = f"{supabase_url.rstrip('/')}/auth/v1/.well-known/jwks.json"
            try:
                resp = await http_client.get(jwks_url, timeout=5.0)
                if resp.status_code == 200:
                    data = resp.json()
                    parsed: dict[str, Any] = {}
                    for jwk_dict in data.get("keys", []):
                        key_id = jwk_dict.get("kid")
                        if key_id:
                            parsed[key_id] = jwt.PyJWK.from_dict(jwk_dict).key
                    if parsed:
                        self._keys = parsed
                        self._expires_at = now + self.ttl_seconds
            except Exception:
                logger.warning("Failed to refresh Supabase JWKS metadata.")
                return None

        if kid and kid in self._keys:
            return self._keys[kid]
        if len(self._keys) == 1:
            return next(iter(self._keys.values()))
        return None


_jwks_cache = _JWKSCache()


def _sanitize_profile_metadata(meta: Any) -> tuple[str | None, str | None]:
    """Extract display-only name and avatar URL from Supabase user_metadata (never used for authz)."""
    if not isinstance(meta, dict):
        return None, None
    raw_name = meta.get("full_name") or meta.get("name") or meta.get("display_name")
    full_name = raw_name.strip()[:100] if isinstance(raw_name, str) and raw_name.strip() else None

    raw_avatar = meta.get("avatar_url") or meta.get("picture")
    avatar_url: str | None = None
    if isinstance(raw_avatar, str):
        cleaned = raw_avatar.strip()
        if cleaned.startswith(("https://", "http://")) and len(cleaned) <= 1024:
            avatar_url = cleaned
    return full_name, avatar_url


def _extract_user_from_claims(claims: dict[str, Any], token: str) -> AuthenticatedUser:
    sub = claims.get("sub")
    if not sub or not isinstance(sub, str):
        raise AppError(status_code=401, code="invalid_token", message="Invalid authentication token.")
    email = claims.get("email") if isinstance(claims.get("email"), str) else None
    full_name, avatar_url = _sanitize_profile_metadata(claims.get("user_metadata"))
    return AuthenticatedUser(
        id=sub,
        email=email,
        access_token=token,
        full_name=full_name,
        avatar_url=avatar_url,
    )


async def verify_supabase_token(
    token: str,
    settings: Settings,
    http_client: httpx.AsyncClient,
) -> AuthenticatedUser:
    """Verify a Supabase Auth JWT via HS256 secret, JWKS, or Supabase /auth/v1/user."""
    if not token or not token.strip():
        raise AppError(status_code=401, code="unauthorized", message="Authentication required.")

    try:
        header = jwt.get_unverified_header(token)
    except InvalidTokenError as exc:
        raise AppError(status_code=401, code="invalid_token", message="Invalid authentication token.") from exc

    alg = str(header.get("alg", ""))
    kid = header.get("kid") if isinstance(header.get("kid"), str) else None
    jwt_secret = settings.supabase_jwt_secret.get_secret_value().strip()

    # 1. Symmetric HS256 verification when SUPABASE_JWT_SECRET is configured
    if alg.startswith("HS") and jwt_secret:
        try:
            claims = jwt.decode(
                token,
                jwt_secret,
                algorithms=[alg],
                audience="authenticated",
                leeway=30,
                options={"verify_aud": True},
            )
            return _extract_user_from_claims(claims, token)
        except InvalidTokenError as exc:
            logger.warning("HS256 JWT verification failed: %s", type(exc).__name__)
            raise AppError(status_code=401, code="invalid_token", message="Invalid or expired token.") from exc

    # 2. Asymmetric verification (ES256 / RS256) via Supabase JWKS endpoint
    if alg in {"ES256", "ES384", "RS256", "RS384", "EdDSA"} and settings.supabase_url:
        signing_key = await _jwks_cache.get_signing_key(settings.supabase_url, kid, http_client)
        if signing_key is not None:
            try:
                claims = jwt.decode(
                    token,
                    signing_key,
                    algorithms=[alg],
                    audience="authenticated",
                    leeway=30,
                    options={"verify_aud": True},
                )
                return _extract_user_from_claims(claims, token)
            except jwt.ImmatureSignatureError:
                logger.warning(
                    "JWKS JWT iat/nbf ahead of local clock (%s); verifying via Supabase Auth API.",
                    alg,
                )
            except InvalidTokenError as exc:
                logger.warning("JWKS JWT verification failed (%s): %s", alg, type(exc).__name__)
                raise AppError(status_code=401, code="invalid_token", message="Invalid or expired token.") from exc

    # 3. Fallback verification directly against Supabase Auth API (/auth/v1/user)
    if settings.supabase_url and settings.supabase_anon_key:
        auth_url = f"{settings.supabase_url.rstrip('/')}/auth/v1/user"
        try:
            resp = await http_client.get(
                auth_url,
                headers={
                    "Authorization": f"Bearer {token}",
                    "apikey": settings.supabase_anon_key,
                },
                timeout=8.0,
            )
        except httpx.HTTPError as exc:
            raise AppError(
                status_code=503,
                code="auth_unavailable",
                message="Authentication service is temporarily unavailable.",
            ) from exc

        if resp.status_code == 200:
            data = resp.json()
            user_id = data.get("id")
            if isinstance(user_id, str) and user_id:
                email = data.get("email") if isinstance(data.get("email"), str) else None
                full_name, avatar_url = _sanitize_profile_metadata(data.get("user_metadata"))
                return AuthenticatedUser(
                    id=user_id,
                    email=email,
                    access_token=token,
                    full_name=full_name,
                    avatar_url=avatar_url,
                )
        raise AppError(status_code=401, code="invalid_token", message="Invalid or expired token.")

    raise AppError(
        status_code=500,
        code="auth_not_configured",
        message="Authentication verification is not configured on the server.",
    )


async def get_current_user(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    settings: Settings = Depends(get_settings),
) -> AuthenticatedUser:
    """FastAPI dependency enforcing valid Bearer token authentication."""
    if credentials is None or credentials.scheme.lower() != "bearer" or not credentials.credentials:
        raise AppError(
            status_code=401,
            code="unauthorized",
            message="Missing or invalid Authorization Bearer token.",
        )

    http_client: httpx.AsyncClient = request.app.state.http_client
    return await verify_supabase_token(credentials.credentials, settings, http_client)
