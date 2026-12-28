from __future__ import annotations

import ipaddress
import math
import time
from collections import deque
from threading import Lock

from fastapi import Request

from app.middleware.errors import AppError

_DEFAULT_PRUNE_INTERVAL_SECONDS = 60.0
_DEFAULT_MAX_KEYS_BEFORE_PRUNE = 1024


def _parse_valid_ip(candidate: str) -> str | None:
    cleaned = candidate.strip()
    if not cleaned:
        return None
    try:
        return str(ipaddress.ip_address(cleaned))
    except ValueError:
        return None


def extract_client_ip(request: Request, *, trusted_proxy_hops: int = 1) -> str:
    """Return client IP from the rightmost trusted X-Forwarded-For hop or socket peer.

    Reverse proxies (Render, Cloudflare, nginx) append the real connecting client IP to the
    right side of X-Forwarded-For, whereas clients can spoof arbitrary leftmost entries.
    """
    forwarded = request.headers.get("x-forwarded-for", "")
    if forwarded:
        valid_hops = [ip for part in forwarded.split(",") if (ip := _parse_valid_ip(part)) is not None]
        if valid_hops:
            hops = max(1, trusted_proxy_hops)
            idx = -hops if len(valid_hops) >= hops else 0
            return valid_hops[idx]

    if request.client and request.client.host:
        parsed_peer = _parse_valid_ip(request.client.host)
        return parsed_peer if parsed_peer is not None else request.client.host.strip()
    return "unknown"


class SlidingWindowRateLimiter:
    """Thread-safe sliding-window rate limiter with expired-key pruning to prevent unbounded growth."""

    def __init__(
        self,
        window_seconds: int = 60,
        *,
        prune_interval_seconds: float = _DEFAULT_PRUNE_INTERVAL_SECONDS,
        max_keys_before_prune: int = _DEFAULT_MAX_KEYS_BEFORE_PRUNE,
    ) -> None:
        self.window_seconds = window_seconds
        self.prune_interval_seconds = max(0.0, float(prune_interval_seconds))
        self.max_keys_before_prune = max(1, int(max_keys_before_prune))
        self._hits: dict[str, deque[float]] = {}
        self._last_prune: float = time.monotonic()
        self._lock = Lock()

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()
            self._last_prune = time.monotonic()

    def _prune_expired_locked(self, now: float, cutoff: float) -> None:
        expired_keys = [
            key
            for key, bucket in self._hits.items()
            if not bucket or bucket[-1] <= cutoff
        ]
        for key in expired_keys:
            self._hits.pop(key, None)
        self._last_prune = now

    def prune_expired(self) -> int:
        """Explicitly drop expired/empty buckets and return the number of keys removed."""
        now = time.monotonic()
        cutoff = now - self.window_seconds
        with self._lock:
            before = len(self._hits)
            self._prune_expired_locked(now, cutoff)
            return before - len(self._hits)

    def check(self, key: str, limit: int) -> None:
        now = time.monotonic()
        cutoff = now - self.window_seconds

        with self._lock:
            if (
                now - self._last_prune >= self.prune_interval_seconds
                or len(self._hits) >= self.max_keys_before_prune
            ):
                self._prune_expired_locked(now, cutoff)

            bucket = self._hits.get(key)
            if bucket is not None:
                while bucket and bucket[0] <= cutoff:
                    bucket.popleft()
                if not bucket:
                    self._hits.pop(key, None)
                    bucket = None

            if bucket is not None and len(bucket) >= limit:
                oldest = bucket[0]
                retry_after = max(1, math.ceil(self.window_seconds - (now - oldest)))
                raise AppError(
                    status_code=429,
                    code="rate_limit_exceeded",
                    message="Too many requests. Please wait a moment before trying again.",
                    headers={"Retry-After": str(retry_after)},
                    details={"retry_after_seconds": retry_after},
                )

            if limit <= 0:
                raise AppError(
                    status_code=429,
                    code="rate_limit_exceeded",
                    message="Too many requests. Please wait a moment before trying again.",
                    headers={"Retry-After": str(max(1, self.window_seconds))},
                    details={"retry_after_seconds": max(1, self.window_seconds)},
                )

            if bucket is None:
                bucket = deque()
                self._hits[key] = bucket
            bucket.append(now)


rate_limiter = SlidingWindowRateLimiter(window_seconds=60)


def enforce_chat_rate_limit(request: Request, user_id: str, limit_per_minute: int) -> None:
    """Enforce both per-user and per-IP rate limits on chat endpoints."""
    ip = extract_client_ip(request)
    rate_limiter.check(f"chat:user:{user_id}", limit_per_minute)
    rate_limiter.check(f"chat:ip:{ip}", limit_per_minute * 2)


def enforce_upload_rate_limit(request: Request, user_id: str, limit_per_minute: int) -> None:
    """Enforce both per-user and per-IP rate limits on upload endpoints (R2)."""
    ip = extract_client_ip(request)
    rate_limiter.check(f"upload:user:{user_id}", limit_per_minute)
    rate_limiter.check(f"upload:ip:{ip}", limit_per_minute * 2)
