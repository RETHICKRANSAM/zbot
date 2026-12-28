from __future__ import annotations

import asyncio
import logging
import math
from collections.abc import Callable
from typing import Any

from google.genai import errors as genai_errors
from google.genai import types as genai_types

from app.config import Settings
from app.middleware.errors import AppError
from app.services.llm_service import (
    _default_genai_client_factory,
    _sanitize_error_detail,
    classify_gemini_api_error,
)

logger = logging.getLogger("zchatbot.embeddings")


def l2_normalize(vector: list[float]) -> list[float]:
    """L2-normalize an embedding vector (required for MRL truncated 1536-dim cosine similarity)."""
    if not vector:
        raise AppError(
            status_code=502,
            code="embedding_invalid_vector",
            message="Embedding provider returned an empty vector.",
        )

    values: list[float] = []
    squared_sum = 0.0
    for item in vector:
        f = float(item)
        if not math.isfinite(f):
            raise AppError(
                status_code=502,
                code="embedding_invalid_vector",
                message="Embedding provider returned non-finite vector values.",
            )
        values.append(f)
        squared_sum += f * f

    norm = math.sqrt(squared_sum)
    if norm <= 0.0:
        raise AppError(
            status_code=502,
            code="embedding_invalid_vector",
            message="Embedding provider returned a zero-norm vector.",
        )
    return [v / norm for v in values]


class EmbeddingService:
    """Generates L2-normalized Gemini embeddings using the official google-genai SDK."""

    def __init__(
        self,
        settings: Settings,
        genai_client_factory: Callable[[str, int], Any] | None = None,
    ) -> None:
        self.settings = settings
        self.model = (settings.embedding_model or "gemini-embedding-001").strip()
        self.dimensions = int(settings.embedding_dimensions)
        self.timeout_seconds = float(settings.embedding_timeout_seconds)
        self.batch_size = max(1, int(settings.embedding_batch_size))
        self.genai_client_factory = genai_client_factory or _default_genai_client_factory

    def _get_client(self) -> Any:
        api_key = self.settings.resolve_embedding_api_key()
        if not api_key:
            raise AppError(
                status_code=503,
                code="embedding_not_configured",
                message="Gemini embedding API key is not configured on the server.",
            )
        return self.genai_client_factory(api_key, int(self.timeout_seconds * 1000))

    def _map_genai_error(self, exc: genai_errors.APIError) -> AppError:
        info = classify_gemini_api_error(exc)
        logger.warning(
            "Gemini embedding API error: model=%s http_code=%s category=%s detail=%s",
            self.model,
            info.http_code,
            info.category,
            info.safe_log_detail,
        )
        if info.category == "auth_error":
            return AppError(
                status_code=502,
                code="embedding_auth_error",
                message="Embedding service authentication failed. Check server API key configuration.",
            )
        if info.category in {"quota_exhausted", "rate_limited"}:
            return AppError(
                status_code=429,
                code="embedding_rate_limited",
                message="Embedding service rate limit or quota reached. Please try again shortly.",
            )
        if info.category in {"billing_restricted", "permission_error"}:
            return AppError(
                status_code=403,
                code="embedding_permission_denied",
                message="Server API project lacks permission for the configured embedding model.",
            )
        if info.category == "unsupported_model":
            return AppError(
                status_code=400,
                code="embedding_unsupported_model",
                message=f"Embedding model '{self.model}' is not available.",
            )
        return AppError(
            status_code=503,
            code="embedding_service_unavailable",
            message="Embedding service is temporarily unavailable. Please try again.",
        )

    def _extract_vectors(self, response: Any, expected_count: int) -> list[list[float]]:
        raw_embeddings = getattr(response, "embeddings", None) or []
        if len(raw_embeddings) != expected_count:
            raise AppError(
                status_code=502,
                code="embedding_count_mismatch",
                message=f"Embedding provider returned {len(raw_embeddings)} vectors for {expected_count} inputs.",
            )

        normalized: list[list[float]] = []
        for emb in raw_embeddings:
            values = getattr(emb, "values", None)
            if not isinstance(values, (list, tuple)):
                raise AppError(
                    status_code=502,
                    code="embedding_invalid_vector",
                    message="Embedding provider returned a malformed embedding payload.",
                )
            if len(values) != self.dimensions:
                raise AppError(
                    status_code=502,
                    code="embedding_dimension_mismatch",
                    message=f"Expected {self.dimensions}-dim embedding but received {len(values)} dimensions.",
                )
            normalized.append(l2_normalize(list(values)))
        return normalized

    async def _embed_batch(
        self,
        client: Any,
        texts: list[str],
        *,
        task_type: str,
        title: str | None = None,
    ) -> list[list[float]]:
        config_kwargs: dict[str, Any] = {
            "output_dimensionality": self.dimensions,
            "task_type": task_type,
        }
        if title and task_type == "RETRIEVAL_DOCUMENT":
            config_kwargs["title"] = title[:120]
        config = genai_types.EmbedContentConfig(**config_kwargs)

        contents: Any = texts[0] if len(texts) == 1 else texts
        max_retries = min(self.settings.llm_max_retries, 2)
        base_delay = self.settings.llm_retry_base_delay_seconds

        for attempt in range(max_retries + 1):
            try:
                response = await asyncio.wait_for(
                    client.aio.models.embed_content(
                        model=self.model,
                        contents=contents,
                        config=config,
                    ),
                    timeout=self.timeout_seconds,
                )
                return self._extract_vectors(response, expected_count=len(texts))
            except genai_errors.APIError as exc:
                info = classify_gemini_api_error(exc)
                if info.should_retry and attempt < max_retries:
                    await asyncio.sleep(base_delay * (2**attempt))
                    continue
                raise self._map_genai_error(exc) from exc
            except asyncio.TimeoutError as exc:
                logger.warning("Gemini embedding request timed out after %.1fs (model=%s)", self.timeout_seconds, self.model)
                raise AppError(
                    status_code=504,
                    code="embedding_timeout",
                    message="Embedding request timed out. Please try again.",
                ) from exc
            except AppError:
                raise
            except Exception as exc:
                safe_detail = _sanitize_error_detail(str(exc))
                logger.error("Unexpected embedding error (%s): %s", type(exc).__name__, safe_detail[:120])
                raise AppError(
                    status_code=502,
                    code="embedding_failed",
                    message="Failed to generate text embeddings.",
                ) from exc

        raise AppError(
            status_code=503,
            code="embedding_service_unavailable",
            message="Embedding service is temporarily unavailable.",
        )

    async def embed_texts(
        self,
        texts: list[str],
        *,
        task_type: str = "RETRIEVAL_DOCUMENT",
        title: str | None = None,
    ) -> list[list[float]]:
        """Embed a batch of texts into L2-normalized vectors of size `settings.embedding_dimensions`."""
        if not texts:
            return []
        cleaned = [(t or "").strip() for t in texts]
        if any(not t for t in cleaned):
            raise AppError(
                status_code=400,
                code="invalid_embedding_input",
                message="Cannot generate embeddings for empty text.",
            )

        client = self._get_client()
        vectors: list[list[float]] = []
        for start in range(0, len(cleaned), self.batch_size):
            batch = cleaned[start : start + self.batch_size]
            batch_vectors = await self._embed_batch(client, batch, task_type=task_type, title=title)
            vectors.extend(batch_vectors)
        return vectors

    async def embed_text(
        self,
        text: str,
        *,
        task_type: str = "RETRIEVAL_DOCUMENT",
        title: str | None = None,
    ) -> list[float]:
        """Embed a single text string into an L2-normalized vector."""
        vectors = await self.embed_texts([text], task_type=task_type, title=title)
        return vectors[0]

    async def embed_query(self, query: str) -> list[float]:
        """Embed a search query optimized for retrieval against stored document/memory vectors."""
        return await self.embed_text(query, task_type="RETRIEVAL_QUERY")
