from __future__ import annotations

import logging
import uuid
from typing import Any
from urllib.parse import quote

import httpx

from app.auth.dependencies import AuthenticatedUser
from app.config import Settings
from app.db.supabase_client import SupabaseUserDB
from app.middleware.errors import AppError
from app.schemas.images import ImageRecordResponse

logger = logging.getLogger("zchatbot.image_storage")

ALLOWED_IMAGE_MIME_TYPES: dict[str, str] = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
}


def validate_image_bytes(
    data: bytes,
    declared_mime: str | None = None,
    *,
    max_bytes: int = 10 * 1024 * 1024,
) -> tuple[str, str]:
    """Validate uploaded/generated image bytes via magic headers and enforce size & format limits."""
    if not data:
        raise AppError(status_code=400, code="invalid_image_file", message="Image file cannot be empty.")

    if len(data) > max_bytes:
        max_mb = max(1, max_bytes // (1024 * 1024))
        raise AppError(
            status_code=413,
            code="image_too_large",
            message=f"Image exceeds the maximum allowed size of {max_mb} MB.",
        )

    detected_mime: str | None = None
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        detected_mime = "image/png"
    elif data.startswith(b"\xff\xd8\xff"):
        detected_mime = "image/jpeg"
    elif len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        detected_mime = "image/webp"

    if not detected_mime:
        raise AppError(
            status_code=400,
            code="invalid_image_file",
            message="Unsupported image format. Only valid PNG, JPG, and WebP images are allowed.",
        )

    if declared_mime:
        normalized_declared = declared_mime.split(";")[0].strip().lower()
        if normalized_declared == "image/jpg":
            normalized_declared = "image/jpeg"
        if normalized_declared not in {"", "application/octet-stream"} and normalized_declared != detected_mime:
            raise AppError(
                status_code=400,
                code="invalid_image_file",
                message="File extension or MIME type does not match the actual image bytes.",
            )

    return detected_mime, ALLOWED_IMAGE_MIME_TYPES[detected_mime]


def _append_download_query(signed_url: str, filename: str) -> str:
    sep = "&" if "?" in signed_url else "?"
    return f"{signed_url}{sep}download={quote(filename)}"


class ImageStorageService:
    """Manages private Supabase Storage objects (`z-generated-images`) and `generated_images` metadata via user RLS."""

    def __init__(
        self,
        settings: Settings,
        db: SupabaseUserDB,
        http_client: httpx.AsyncClient,
    ) -> None:
        self.settings = settings
        self.db = db
        self.http_client = http_client
        self.base_url = settings.supabase_url.rstrip("/")
        self.anon_key = settings.supabase_anon_key
        self.bucket = settings.image_bucket_name

    def _ensure_configured(self) -> None:
        if not self.base_url or not self.anon_key:
            raise AppError(
                status_code=500,
                code="storage_not_configured",
                message="Supabase storage is not configured on the server.",
            )

    def _auth_headers(self, user: AuthenticatedUser, *, content_type: str | None = None) -> dict[str, str]:
        headers = {
            "apikey": self.anon_key,
            "Authorization": f"Bearer {user.access_token}",
        }
        if content_type:
            headers["Content-Type"] = content_type
        return headers

    def _normalize_signed_url(self, raw_signed: str) -> str:
        cleaned = (raw_signed or "").strip()
        if cleaned.startswith(("https://", "http://")):
            return cleaned
        if cleaned.startswith("/storage/v1/"):
            return f"{self.base_url}{cleaned}"
        if cleaned.startswith("/object/"):
            return f"{self.base_url}/storage/v1{cleaned}"
        return f"{self.base_url}/storage/v1/{cleaned.lstrip('/')}"

    async def upload_bytes(
        self,
        user: AuthenticatedUser,
        storage_path: str,
        data: bytes,
        mime_type: str,
    ) -> None:
        self._ensure_configured()
        url = f"{self.base_url}/storage/v1/object/{self.bucket}/{storage_path}"
        headers = {**self._auth_headers(user, content_type=mime_type), "x-upsert": "true"}
        try:
            resp = await self.http_client.post(url, headers=headers, content=data, timeout=30.0)
        except httpx.HTTPError as exc:
            logger.error("Supabase storage upload network failure: %s", type(exc).__name__)
            raise AppError(
                status_code=503,
                code="storage_unavailable",
                message="Image storage service is temporarily unavailable.",
            ) from exc

        if resp.status_code == 401:
            raise AppError(status_code=401, code="invalid_token", message="Invalid or expired token.")
        if resp.status_code == 403:
            raise AppError(status_code=403, code="forbidden", message="Permission denied when uploading image.")
        if resp.status_code >= 400:
            logger.error("Supabase storage upload error: status=%s bucket=%s", resp.status_code, self.bucket)
            raise AppError(
                status_code=502,
                code="storage_upload_failed",
                message="Failed to store image in private storage.",
            )

    async def download_bytes(self, user: AuthenticatedUser, storage_path: str) -> tuple[bytes, str]:
        self._ensure_configured()
        url = f"{self.base_url}/storage/v1/object/authenticated/{self.bucket}/{storage_path}"
        try:
            resp = await self.http_client.get(url, headers=self._auth_headers(user), timeout=30.0)
        except httpx.HTTPError as exc:
            logger.error("Supabase storage download network failure: %s", type(exc).__name__)
            raise AppError(
                status_code=503,
                code="storage_unavailable",
                message="Image storage service is temporarily unavailable.",
            ) from exc

        if resp.status_code == 401:
            raise AppError(status_code=401, code="invalid_token", message="Invalid or expired token.")
        if resp.status_code in {403, 404}:
            raise AppError(status_code=404, code="not_found", message="Image not found.")
        if resp.status_code >= 400:
            logger.error("Supabase storage download error: status=%s", resp.status_code)
            raise AppError(status_code=502, code="storage_download_failed", message="Could not retrieve image.")

        content_type = resp.headers.get("content-type", "")
        mime_type, _ = validate_image_bytes(
            resp.content,
            declared_mime=content_type or None,
            max_bytes=max(self.settings.image_max_upload_mb, 15) * 1024 * 1024,
        )
        return resp.content, mime_type

    async def create_signed_url(self, user: AuthenticatedUser, storage_path: str) -> str:
        self._ensure_configured()
        url = f"{self.base_url}/storage/v1/object/sign/{self.bucket}/{storage_path}"
        try:
            resp = await self.http_client.post(
                url,
                headers=self._auth_headers(user, content_type="application/json"),
                json={"expiresIn": self.settings.image_signed_url_expiry_seconds},
                timeout=15.0,
            )
        except httpx.HTTPError as exc:
            logger.error("Supabase storage sign URL network failure: %s", type(exc).__name__)
            raise AppError(
                status_code=503,
                code="storage_unavailable",
                message="Could not generate secure image link.",
            ) from exc

        if resp.status_code == 401:
            raise AppError(status_code=401, code="invalid_token", message="Invalid or expired token.")
        if resp.status_code in {403, 404}:
            raise AppError(status_code=404, code="not_found", message="Image not found.")
        if resp.status_code >= 400:
            logger.error("Supabase storage sign URL error: status=%s", resp.status_code)
            raise AppError(status_code=502, code="storage_sign_failed", message="Could not generate image URL.")

        payload = resp.json()
        raw_signed = payload.get("signedURL") or payload.get("signedUrl") or ""
        if not raw_signed:
            raise AppError(status_code=502, code="storage_sign_failed", message="Empty signed URL returned.")
        return self._normalize_signed_url(raw_signed)

    async def save_image(
        self,
        user: AuthenticatedUser,
        *,
        data: bytes,
        mime_type: str,
        prompt: str,
        model: str,
        image_type: str,
        aspect_ratio: str = "1:1",
        conversation_id: str | None = None,
        parent_image_id: str | None = None,
        original_image_id: str | None = None,
    ) -> dict[str, Any]:
        ext = ALLOWED_IMAGE_MIME_TYPES.get(mime_type, "png")
        image_id = str(uuid.uuid4())
        storage_path = f"{user.id}/{image_id}.{ext}"

        await self.upload_bytes(user, storage_path, data, mime_type)

        row_payload: dict[str, Any] = {
            "id": image_id,
            "user_id": user.id,
            "prompt": prompt,
            "model": model,
            "image_type": image_type,
            "aspect_ratio": aspect_ratio,
            "mime_type": mime_type,
            "storage_path": storage_path,
        }
        if conversation_id:
            row_payload["conversation_id"] = conversation_id
        if parent_image_id:
            row_payload["parent_image_id"] = parent_image_id
        if original_image_id:
            row_payload["original_image_id"] = original_image_id

        rows = await self.db._request(
            "POST",
            "generated_images",
            user,
            json_body=row_payload,
            prefer="return=representation",
        )
        if not rows:
            raise AppError(status_code=500, code="create_failed", message="Failed to save image metadata.")
        return rows[0]

    async def get_image_record(self, user: AuthenticatedUser, image_id: str) -> dict[str, Any]:
        rows = await self.db._request(
            "GET",
            "generated_images",
            user,
            params={
                "id": f"eq.{image_id}",
                "user_id": f"eq.{user.id}",
                "select": "*",
                "limit": "1",
            },
        )
        if not rows:
            raise AppError(status_code=404, code="not_found", message="Image not found.")
        return rows[0]

    async def list_image_records(
        self,
        user: AuthenticatedUser,
        *,
        conversation_id: str | None = None,
        limit: int = 50,
    ) -> list[dict[str, Any]]:
        params: dict[str, str] = {
            "user_id": f"eq.{user.id}",
            "select": "*",
            "order": "created_at.desc",
            "limit": str(limit),
        }
        if conversation_id:
            params["conversation_id"] = f"eq.{conversation_id}"
        rows = await self.db._request("GET", "generated_images", user, params=params)
        return rows or []

    async def hydrate_response(
        self,
        user: AuthenticatedUser,
        row: dict[str, Any],
        *,
        caption: str | None = None,
    ) -> ImageRecordResponse:
        signed_url = await self.create_signed_url(user, str(row["storage_path"]))
        ext = ALLOWED_IMAGE_MIME_TYPES.get(str(row.get("mime_type") or ""), "png")
        filename = f"z-image-{str(row['id'])[:8]}.{ext}"
        download_url = _append_download_query(signed_url, filename)
        return ImageRecordResponse(
            id=row["id"],
            user_id=row["user_id"],
            conversation_id=row.get("conversation_id"),
            parent_image_id=row.get("parent_image_id"),
            original_image_id=row.get("original_image_id"),
            prompt=row["prompt"],
            model=row["model"],
            image_type=row["image_type"],
            aspect_ratio=row.get("aspect_ratio") or "1:1",
            mime_type=row.get("mime_type") or "image/png",
            storage_path=row["storage_path"],
            signed_url=signed_url,
            download_url=download_url,
            caption=caption,
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )
