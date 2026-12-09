from __future__ import annotations

import math
import time
from collections import defaultdict, deque
from threading import Lock

from fastapi import Request

from app.middleware.errors import AppError


def extract_client_ip(request: Request) -> str:
    """Return client IP safely from X-Forwarded-For or socket peer."""
    forwarded = request.headers.get("x-forwarded-for", "")
    if forwarded:
        first_hop = forwarded.split(",")[0].strip()
        if first_hop:
            return first_hop
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


class SlidingWindowRateLimiter:
    """Thread-safe sliding-window rate limiter enforcing per-user and per-IP quotas."""

    def __init__(self, window_seconds: int = 60) -> None:
        self.window_seconds = window_seconds
        self._hits: dict[str, deque[float]] = defaultdict(deque)
        self._lock = Lock()

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()

    def check(self, key: str, limit: int) -> None:
        now = time.monotonic()
        cutoff = now - self.window_seconds

        with self._lock:
            bucket = self._hits[key]
            while bucket and bucket[0] <= cutoff:
                bucket.popleft()

            if len(bucket) >= limit:
                oldest = bucket[0]
                retry_after = max(1, math.ceil(self.window_seconds - (now - oldest)))
                raise AppError(
                    status_code=429,
                    code="rate_limit_exceeded",
                    message="Too many requests. Please wait a moment before trying again.",
                    headers={"Retry-After": str(retry_after)},
                    details={"retry_after_seconds": retry_after},
                )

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
