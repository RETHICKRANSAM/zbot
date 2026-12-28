from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, File, Query, Request, Response, UploadFile, status
from pydantic import BaseModel, Field, field_validator

from app.auth.dependencies import AuthenticatedUser, get_current_user
from app.config import Settings, get_settings
from app.db.supabase_client import SupabaseUserDB
from app.middleware.errors import AppError
from app.middleware.rate_limit import enforce_chat_rate_limit, enforce_upload_rate_limit
from app.services.document_service import DocumentService
from app.services.embedding_service import EmbeddingService

router = APIRouter(prefix="/api/documents", tags=["documents"])


class DocumentResponse(BaseModel):
    id: UUID
    user_id: UUID
    name: str
    mime_type: str
    size_bytes: int
    storage_path: str
    status: Literal["pending", "processing", "ready", "error"]
    error_message: str | None = None
    page_count: int | None = None
    created_at: datetime
    updated_at: datetime


class DocumentSearchRequest(BaseModel):
    query: str = Field(..., min_length=1, max_length=2000)
    document_id: UUID | None = None
    top_k: int | None = Field(default=None, ge=1, le=20)
    similarity_threshold: float | None = Field(default=None, ge=0.0, le=1.0)

    @field_validator("query")
    @classmethod
    def strip_query(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Search query cannot be blank.")
        return cleaned


class DocumentChunkMatch(BaseModel):
    id: UUID
    document_id: UUID
    document_name: str
    page: int
    text: str
    similarity: float
    citation: str


class DocumentCitation(BaseModel):
    document_id: str
    document_name: str
    page: int
    label: str
    similarity: float


class DocumentSearchResponse(BaseModel):
    matches: list[DocumentChunkMatch]
    citations: list[DocumentCitation]


def _ensure_documents_enabled(settings: Settings) -> None:
    if not settings.feature_documents:
        raise AppError(
            status_code=403,
            code="feature_disabled",
            message="Document RAG is currently disabled on the server.",
        )


def _get_document_service(
    request: Request,
    settings: Settings = Depends(get_settings),
) -> DocumentService:
    http_client = request.app.state.http_client
    embedding_factory = getattr(request.app.state, "embedding_client_factory", None) or getattr(
        request.app.state, "genai_client_factory", None
    )
    db = SupabaseUserDB(settings=settings, http_client=http_client)
    embedding_service = EmbeddingService(settings=settings, genai_client_factory=embedding_factory)
    return DocumentService(settings=settings, db=db, embedding_service=embedding_service)


@router.get("", response_model=list[DocumentResponse])
async def list_documents(
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    user: AuthenticatedUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    document_service: DocumentService = Depends(_get_document_service),
) -> list[DocumentResponse]:
    """List uploaded documents belonging to the authenticated user."""
    _ensure_documents_enabled(settings)
    rows = await document_service.list_documents(user, limit=limit, offset=offset)
    return [DocumentResponse(**row) for row in rows]


@router.post("", response_model=DocumentResponse, status_code=status.HTTP_201_CREATED)
async def upload_document(
    request: Request,
    file: UploadFile = File(...),
    user: AuthenticatedUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    document_service: DocumentService = Depends(_get_document_service),
) -> DocumentResponse:
    """Upload, validate, extract, chunk, embed, and store a document (PDF, TXT, MD, CSV)."""
    _ensure_documents_enabled(settings)
    enforce_upload_rate_limit(request, user.id, settings.rate_limit_upload_per_minute)

    max_bytes = settings.max_upload_size_mb * 1024 * 1024
    # Read up to max_bytes + 1 so oversized uploads fail without buffering unbounded memory.
    data = await file.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise AppError(
            status_code=413,
            code="document_too_large",
            message=f"Document exceeds the maximum allowed size of {settings.max_upload_size_mb} MB.",
        )

    row = await document_service.upload_and_process_document(
        user,
        filename=file.filename,
        content_type=file.content_type,
        data=data,
    )
    return DocumentResponse(**row)


@router.post("/search", response_model=DocumentSearchResponse)
async def search_documents(
    request: Request,
    body: DocumentSearchRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    document_service: DocumentService = Depends(_get_document_service),
) -> DocumentSearchResponse:
    """Run semantic similarity search across the authenticated user's indexed documents."""
    _ensure_documents_enabled(settings)
    enforce_chat_rate_limit(request, user.id, settings.rate_limit_chat_per_minute)

    matches, citations = await document_service.search_documents(
        user,
        query=body.query,
        document_id=str(body.document_id) if body.document_id else None,
        top_k=body.top_k,
        similarity_threshold=body.similarity_threshold,
    )
    return DocumentSearchResponse(
        matches=[DocumentChunkMatch(**m) for m in matches],
        citations=[DocumentCitation(**c) for c in citations],
    )


@router.get("/{doc_id}", response_model=DocumentResponse)
async def get_document(
    doc_id: UUID,
    user: AuthenticatedUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    document_service: DocumentService = Depends(_get_document_service),
) -> DocumentResponse:
    """Fetch metadata and indexing status for a single user-owned document."""
    _ensure_documents_enabled(settings)
    row = await document_service.get_document(user, str(doc_id))
    return DocumentResponse(**row)


@router.delete("/{doc_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_document(
    doc_id: UUID,
    user: AuthenticatedUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    document_service: DocumentService = Depends(_get_document_service),
) -> Response:
    """Delete a user-owned document, its cascaded chunks, and its private storage object."""
    _ensure_documents_enabled(settings)
    await document_service.delete_document(user, str(doc_id))
    return Response(status_code=status.HTTP_204_NO_CONTENT)
