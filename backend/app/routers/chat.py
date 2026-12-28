from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from fastapi.responses import StreamingResponse

from app.auth.dependencies import AuthenticatedUser, get_current_user
from app.config import Settings, get_settings
from app.db.supabase_client import SupabaseUserDB
from app.middleware.rate_limit import enforce_chat_rate_limit
from app.schemas.models import (
    ChatCompletionResponse,
    ChatEditRequest,
    ChatStopRequest,
    ChatStopResponse,
    ChatStreamRequest,
)
from app.services.chat_service import ChatService
from app.services.document_service import DocumentService
from app.services.embedding_service import EmbeddingService
from app.services.image_service import GeminiImageService
from app.services.image_storage_service import ImageStorageService
from app.services.llm_service import LLMService
from app.services.memory_service import MemoryService
from app.services.web_search_service import TavilySearchService

router = APIRouter(prefix="/api/chat", tags=["chat"])


def _get_chat_service(request: Request, settings: Settings = Depends(get_settings)) -> ChatService:
    http_client = request.app.state.http_client
    genai_client_factory = getattr(request.app.state, "genai_client_factory", None)
    db = SupabaseUserDB(settings=settings, http_client=http_client)
    llm = LLMService(settings=settings, http_client=http_client, genai_client_factory=genai_client_factory)
    web_search = TavilySearchService(settings=settings, http_client=http_client)
    image_service = GeminiImageService(
        settings=settings,
        genai_client_factory=genai_client_factory,
        http_client=http_client,
    )
    image_storage = ImageStorageService(settings=settings, db=db, http_client=http_client)
    embedding_factory = getattr(request.app.state, "embedding_client_factory", None) or genai_client_factory
    embedding_service = EmbeddingService(settings=settings, genai_client_factory=embedding_factory)
    memory_service = MemoryService(settings=settings, db=db, embedding_service=embedding_service)
    document_service = DocumentService(settings=settings, db=db, embedding_service=embedding_service)
    return ChatService(
        settings=settings,
        db=db,
        llm=llm,
        web_search_service=web_search,
        image_service=image_service,
        image_storage=image_storage,
        memory_service=memory_service,
        document_service=document_service,
    )


@router.post("", response_model=ChatCompletionResponse)
async def complete_chat(
    request: Request,
    body: ChatStreamRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    chat_service: ChatService = Depends(_get_chat_service),
) -> ChatCompletionResponse:
    """Send a user prompt (or regenerate) and return the completed assistant response as JSON."""
    enforce_chat_rate_limit(request, user.id, settings.rate_limit_chat_per_minute)
    result = await chat_service.complete_turn(user, body)
    return ChatCompletionResponse(**result)


@router.post("/stream")
async def stream_chat(
    request: Request,
    body: ChatStreamRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    chat_service: ChatService = Depends(_get_chat_service),
) -> StreamingResponse:
    """Send a user prompt (or regenerate) and stream assistant tokens via Server-Sent Events."""
    enforce_chat_rate_limit(request, user.id, settings.rate_limit_chat_per_minute)
    prepared = await chat_service.prepare_turn(user, body)

    return StreamingResponse(
        chat_service.stream_events(user, prepared),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/edit")
async def edit_message(
    request: Request,
    body: ChatEditRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    chat_service: ChatService = Depends(_get_chat_service),
) -> StreamingResponse:
    """Edit an existing user message, truncate subsequent turns, and stream the regenerated response."""
    enforce_chat_rate_limit(request, user.id, settings.rate_limit_chat_per_minute)
    prepared = await chat_service.edit_and_prepare_turn(user, body)

    return StreamingResponse(
        chat_service.stream_events(user, prepared),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/stop", response_model=ChatStopResponse)
async def stop_chat(
    body: ChatStopRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    chat_service: ChatService = Depends(_get_chat_service),
) -> ChatStopResponse:
    """Stop an active streaming response and persist partial text with status='stopped'."""
    result = await chat_service.stop_generation(
        user=user,
        conversation_id=str(body.conversation_id),
        message_id=str(body.message_id),
    )
    return ChatStopResponse(**result)
