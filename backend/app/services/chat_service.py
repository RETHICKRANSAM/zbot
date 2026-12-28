from __future__ import annotations

import asyncio
import copy
import json
import logging
import re
import time
from collections import OrderedDict
from collections.abc import AsyncGenerator
from dataclasses import dataclass, field
from typing import Any

from app.auth.dependencies import AuthenticatedUser
from app.config import ResolvedProvider, Settings
from app.db.supabase_client import SupabaseUserDB
from app.middleware.errors import AppError
from app.schemas.models import ChatEditRequest, ChatStreamRequest, UserModelSettings
from app.schemas.voice import DEFAULT_CURATED_VOICE_ID, SUPPORTED_VOICE_LANGUAGES
from app.services.document_service import DocumentService, format_documents_prompt_block
from app.services.image_service import GeminiImageService, is_image_generation_request
from app.services.image_storage_service import ImageStorageService
from app.services.llm_service import (
    SEARCH_FALLBACK_SYSTEM_ADDENDUM,
    TOPIC_SHIFT_SYSTEM_ADDENDUM,
    LLMService,
    is_contextual_followup,
    should_use_google_search,
)
from app.services.memory_service import MemoryService, format_memories_prompt_block
from app.services.multilingual_service import (
    analyze_multilingual_turn,
    build_voice_style_guidance,
    classify_voice_transcript,
)
from app.services.web_search_service import TavilySearchService, build_contextual_search_query


logger = logging.getLogger("zchatbot.chat")

STREAM_KEEPALIVE_INTERVAL_SECONDS = 8.0
_IDEMPOTENCY_TTL_SECONDS = 900.0
_IDEMPOTENCY_MAX_ENTRIES = 2048
_PENDING_CONVERSATION_TTL_SECONDS = 2.0


def _sse_event(event_name: str, payload: dict[str, Any]) -> str:
    return f"event: {event_name}\ndata: {json.dumps(payload, default=str)}\n\n"


def _build_assistant_metadata(
    client_message_id: str | None = None,
    *,
    web_search: dict[str, Any] | None = None,
    generated_image: dict[str, Any] | None = None,
    document_citations: list[dict[str, Any]] | None = None,
    error_info: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    meta: dict[str, Any] = {}
    if client_message_id:
        meta["client_message_id"] = client_message_id
    if web_search is not None:
        meta["web_search"] = web_search
    if generated_image is not None:
        meta["generated_image"] = generated_image
    if document_citations:
        meta["document_citations"] = document_citations
    if error_info is not None:
        meta.update(error_info)
    return meta or None


async def _await_with_stop(
    coro: Any,
    stop_event: asyncio.Event | None,
) -> tuple[bool, Any]:
    """Await a coroutine unless stop_event fires first; cancels the in-flight task on stop."""
    if stop_event is None:
        return False, await coro
    if stop_event.is_set():
        close = getattr(coro, "close", None)
        if callable(close):
            close()
        return True, None

    work_task = asyncio.create_task(coro)
    stop_task = asyncio.create_task(stop_event.wait())
    try:
        done, _ = await asyncio.wait(
            {work_task, stop_task},
            return_when=asyncio.FIRST_COMPLETED,
        )
        if stop_task in done and work_task not in done:
            work_task.cancel()
            try:
                await work_task
            except (asyncio.CancelledError, Exception):
                pass
            return True, None
        return False, await work_task
    except BaseException:
        if not work_task.done():
            work_task.cancel()
            try:
                await work_task
            except (asyncio.CancelledError, Exception):
                pass
        raise
    finally:
        if not stop_task.done():
            stop_task.cancel()
            try:
                await stop_task
            except (asyncio.CancelledError, Exception):
                pass


async def _cancel_entry_flush(entry: ActiveStreamEntry) -> None:
    task = entry.flush_task
    entry.flush_task = None
    if task is not None and not task.done():
        task.cancel()
        try:
            await task
        except (asyncio.CancelledError, Exception):
            pass


def derive_conversation_title(prompt: str, max_length: int = 52) -> str:
    """Create a readable conversation title from the user's first message."""
    cleaned = re.sub(r"[`*_#>\n\r\t]+", " ", prompt).strip()
    cleaned = re.sub(r"\s+", " ", cleaned)
    if not cleaned:
        return "New Chat"
    if len(cleaned) <= max_length:
        return cleaned
    truncated = cleaned[:max_length].rsplit(" ", 1)[0].strip()
    return f"{truncated or cleaned[:max_length]}..."


@dataclass
class IdempotencyEntry:
    status: str  # "in_flight" | "completed" | "stopped" | "error"
    updated_at: float
    conversation: dict[str, Any] | None = None
    user_message: dict[str, Any] | None = None
    assistant_message: dict[str, Any] | None = None


@dataclass
class ActiveStreamEntry:
    user_id: str
    conversation_id: str
    stop_event: asyncio.Event = field(default_factory=asyncio.Event)
    content: str = ""
    status: str = "streaming"
    finalized: bool = False
    web_search_meta: dict[str, Any] | None = None
    document_citations: list[dict[str, Any]] | None = None
    model: str | None = None
    initial_model: str | None = None
    client_message_id: str | None = None
    conversation: dict[str, Any] | None = None
    user_message: dict[str, Any] | None = None
    flush_task: asyncio.Task[None] | None = None
    saved_message: dict[str, Any] | None = None
    finalize_lock: asyncio.Lock = field(default_factory=asyncio.Lock)


class ActiveStreamRegistry:
    """Tracks active streams, conversation concurrency guards, and client_message_id idempotency."""

    def __init__(self) -> None:
        self._entries: dict[str, ActiveStreamEntry] = {}
        self._preparing_conversations: set[tuple[str, str]] = set()
        self._pending_conversations: dict[tuple[str, str], tuple[str, float]] = {}
        self._idempotency: OrderedDict[tuple[str, str], IdempotencyEntry] = OrderedDict()

    def register(
        self,
        message_id: str,
        user_id: str,
        conversation_id: str,
        *,
        initial_model: str | None = None,
        client_message_id: str | None = None,
        conversation: dict[str, Any] | None = None,
        user_message: dict[str, Any] | None = None,
    ) -> ActiveStreamEntry:
        self.clear_pending(user_id, conversation_id, message_id)
        entry = ActiveStreamEntry(
            user_id=user_id,
            conversation_id=conversation_id,
            model=initial_model,
            initial_model=initial_model,
            client_message_id=client_message_id,
            conversation=copy.deepcopy(conversation),
            user_message=copy.deepcopy(user_message),
        )
        self._entries[message_id] = entry
        return entry

    def get(self, message_id: str) -> ActiveStreamEntry | None:
        return self._entries.get(message_id)

    def get_for_user(self, user_id: str, message_id: str) -> ActiveStreamEntry | None:
        entry = self._entries.get(message_id)
        if entry and entry.user_id == user_id:
            return entry
        return None

    def has_active_conversation(self, user_id: str, conversation_id: str) -> bool:
        for entry in self._entries.values():
            if (
                entry.user_id == user_id
                and entry.conversation_id == conversation_id
                and not entry.finalized
                and not entry.stop_event.is_set()
            ):
                return True
        return False

    def is_conversation_busy(self, user_id: str, conversation_id: str) -> bool:
        key = (user_id, conversation_id)
        if key in self._preparing_conversations:
            return True
        pending = self._pending_conversations.get(key)
        if pending is not None:
            _, expires_at = pending
            if time.monotonic() < expires_at:
                return True
            self._pending_conversations.pop(key, None)
        return self.has_active_conversation(user_id, conversation_id)

    def begin_prepare(self, user_id: str, conversation_id: str) -> None:
        self._preparing_conversations.add((user_id, conversation_id))

    def end_prepare(self, user_id: str, conversation_id: str) -> None:
        self._preparing_conversations.discard((user_id, conversation_id))

    def reserve_pending(self, user_id: str, conversation_id: str, message_id: str) -> None:
        self._pending_conversations[(user_id, conversation_id)] = (
            message_id,
            time.monotonic() + _PENDING_CONVERSATION_TTL_SECONDS,
        )

    def clear_pending(self, user_id: str, conversation_id: str, message_id: str | None = None) -> None:
        key = (user_id, conversation_id)
        pending = self._pending_conversations.get(key)
        if pending is None:
            return
        if message_id is None or pending[0] == message_id:
            self._pending_conversations.pop(key, None)

    def request_stop(self, user_id: str, message_id: str) -> ActiveStreamEntry | None:
        entry = self._entries.get(message_id)
        if entry and entry.user_id == user_id:
            if not entry.finalized:
                entry.stop_event.set()
            return entry
        return None

    def unregister(self, message_id: str) -> None:
        self._entries.pop(message_id, None)

    def _prune_idempotency(self) -> None:
        now = time.monotonic()
        expired_keys = [
            key
            for key, item in self._idempotency.items()
            if now - item.updated_at >= _IDEMPOTENCY_TTL_SECONDS
        ]
        for key in expired_keys:
            self._idempotency.pop(key, None)
        while len(self._idempotency) > _IDEMPOTENCY_MAX_ENTRIES:
            self._idempotency.popitem(last=False)

    def get_idempotency(self, user_id: str, client_message_id: str) -> IdempotencyEntry | None:
        self._prune_idempotency()
        key = (user_id, client_message_id)
        item = self._idempotency.get(key)
        if item is not None:
            self._idempotency.move_to_end(key)
        return item

    def mark_idempotency_in_flight(self, user_id: str, client_message_id: str) -> None:
        self._prune_idempotency()
        key = (user_id, client_message_id)
        self._idempotency[key] = IdempotencyEntry(status="in_flight", updated_at=time.monotonic())
        self._idempotency.move_to_end(key)

    def restore_idempotency(
        self,
        user_id: str,
        client_message_id: str,
        previous: IdempotencyEntry | None,
    ) -> None:
        key = (user_id, client_message_id)
        if previous is None:
            self._idempotency.pop(key, None)
        else:
            self._idempotency[key] = previous
            self._idempotency.move_to_end(key)

    def set_idempotency_result(
        self,
        user_id: str,
        client_message_id: str,
        *,
        status: str,
        conversation: dict[str, Any] | None,
        user_message: dict[str, Any] | None,
        assistant_message: dict[str, Any] | None,
    ) -> None:
        self._prune_idempotency()
        key = (user_id, client_message_id)
        prev = self._idempotency.get(key)
        resolved_conv = conversation if conversation is not None else (prev.conversation if prev else None)
        resolved_user = user_message if user_message is not None else (prev.user_message if prev else None)
        self._idempotency[key] = IdempotencyEntry(
            status=status,
            updated_at=time.monotonic(),
            conversation=copy.deepcopy(resolved_conv),
            user_message=copy.deepcopy(resolved_user),
            assistant_message=copy.deepcopy(assistant_message),
        )
        self._idempotency.move_to_end(key)


active_streams = ActiveStreamRegistry()


@dataclass(frozen=True)
class EffectiveVoiceConfig:
    """Resolved user voice preferences merged with backend defaults."""

    voice_enabled: bool
    voice_id: str
    voice_language: str
    voice_speed: float
    voice_auto_detect: bool


def resolve_effective_voice_config(
    *,
    settings: Settings,
    profile: dict[str, Any],
    request_voice_language: str | None = None,
) -> EffectiveVoiceConfig:
    """Merge backend voice defaults, user profile settings, and optional request language."""
    profile_settings = profile.get("settings") if isinstance(profile.get("settings"), dict) else {}

    raw_enabled = profile_settings.get("voice_enabled")
    voice_enabled = True if raw_enabled is None else bool(raw_enabled)

    default_voice = (settings.elevenlabs_voice_id or DEFAULT_CURATED_VOICE_ID).strip() or DEFAULT_CURATED_VOICE_ID
    raw_voice_id = profile_settings.get("voice_id")
    voice_id = raw_voice_id.strip() if isinstance(raw_voice_id, str) and raw_voice_id.strip() else default_voice

    raw_lang = request_voice_language or profile_settings.get("voice_language") or "auto"
    normalized_lang = str(raw_lang).strip().lower()
    voice_language = normalized_lang if normalized_lang in SUPPORTED_VOICE_LANGUAGES else "auto"

    raw_speed = profile_settings.get("voice_speed")
    if raw_speed is None:
        raw_speed = settings.elevenlabs_voice_speed_default
    try:
        parsed_speed = float(raw_speed)
    except (TypeError, ValueError):
        parsed_speed = float(settings.elevenlabs_voice_speed_default)
    voice_speed = round(max(0.7, min(1.2, parsed_speed)), 2)

    raw_auto = profile_settings.get("voice_auto_detect")
    voice_auto_detect = True if raw_auto is None else bool(raw_auto)

    return EffectiveVoiceConfig(
        voice_enabled=voice_enabled,
        voice_id=voice_id,
        voice_language=voice_language,
        voice_speed=voice_speed,
        voice_auto_detect=voice_auto_detect,
    )


def resolve_effective_model_config(
    *,
    settings: Settings,
    profile: dict[str, Any],
    overrides: UserModelSettings | None = None,
) -> tuple[ResolvedProvider, str, float, int, str]:
    """Merge backend defaults, user profile settings, and optional request overrides."""
    profile_settings = profile.get("settings") if isinstance(profile.get("settings"), dict) else {}

    provider_id = (
        (overrides.provider if overrides else None)
        or profile_settings.get("provider")
        or settings.llm_provider
    )
    provider = settings.resolve_provider(provider_id)

    requested_model = (
        (overrides.model if overrides else None)
        or profile_settings.get("model")
        or settings.llm_default_model
    )
    if provider.models and requested_model not in provider.models:
        # Allow configured default or first available model on that provider
        model = provider.models[0]
    else:
        model = requested_model or settings.llm_default_model

    raw_temp = (
        overrides.temperature
        if overrides and overrides.temperature is not None
        else profile_settings.get("temperature", settings.llm_default_temperature)
    )
    temperature = max(0.0, min(2.0, float(raw_temp)))

    raw_max_tokens = (
        overrides.max_tokens
        if overrides and overrides.max_tokens is not None
        else profile_settings.get("max_tokens", settings.llm_default_max_tokens)
    )
    max_tokens = max(64, min(32768, int(raw_max_tokens)))

    raw_prompt = (
        overrides.system_prompt
        if overrides and overrides.system_prompt is not None
        else profile_settings.get("system_prompt", settings.llm_default_system_prompt)
    )
    system_prompt = str(raw_prompt or settings.llm_default_system_prompt).strip()
    if not system_prompt:
        system_prompt = settings.llm_default_system_prompt

    return provider, model, temperature, max_tokens, system_prompt


class ChatService:
    """Coordinates multi-turn history, SSE streaming, regeneration, and stop persistence."""

    def __init__(
        self,
        settings: Settings,
        db: SupabaseUserDB,
        llm: LLMService,
        web_search_service: TavilySearchService | None = None,
        image_service: GeminiImageService | None = None,
        image_storage: ImageStorageService | None = None,
        memory_service: MemoryService | None = None,
        document_service: DocumentService | None = None,
    ) -> None:
        self.settings = settings
        self.db = db
        self.llm = llm
        self.web_search_service = web_search_service
        self.image_service = image_service
        self.image_storage = image_storage
        self.memory_service = memory_service
        self.document_service = document_service

    async def _retrieve_chat_context(
        self,
        user: AuthenticatedUser,
        query: str,
        *,
        user_wants_memory: bool,
        enable_rag: bool,
    ) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
        """Retrieve optional memory and document RAG context in parallel; never raise on failures."""

        async def _fetch_memories() -> list[dict[str, Any]]:
            if not (self.settings.feature_memory and self.memory_service is not None and user_wants_memory):
                return []
            try:
                return await self.memory_service.safe_retrieve_for_chat(user, query)
            except Exception as exc:
                logger.warning("Memory retrieval skipped unexpectedly (%s)", type(exc).__name__)
                return []

        async def _fetch_documents() -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
            if not (self.settings.feature_documents and self.document_service is not None and enable_rag):
                return [], []
            try:
                docs = await self.document_service.list_documents(user, limit=50)
                if not any(d.get("status") == "ready" for d in docs):
                    return [], []
                return await self.document_service.safe_search_for_chat(user, query)
            except Exception as exc:
                logger.warning("Document RAG retrieval skipped unexpectedly (%s)", type(exc).__name__)
                return [], []

        memories, (doc_matches, doc_citations) = await asyncio.gather(
            _fetch_memories(),
            _fetch_documents(),
        )
        return memories, doc_matches, doc_citations

    async def _build_prepared_turn(
        self,
        *,
        user: AuthenticatedUser,
        profile: dict[str, Any],
        conversation: dict[str, Any],
        existing_messages: list[dict[str, Any]],
        user_message: dict[str, Any] | None,
        retry_assistant_message: dict[str, Any] | None,
        model_overrides: UserModelSettings | None,
        request_web_search: bool | None,
        voice_mode: bool,
        voice_language: str | None,
        stt_language_code: str | None,
        stt_language_probability: float | None,
        client_message_id: str | None,
        reserve_pending_key: bool,
    ) -> dict[str, Any]:
        conversation_id = str(conversation["id"])
        provider, model, temperature, max_tokens, system_prompt = resolve_effective_model_config(
            settings=self.settings,
            profile=profile,
            overrides=model_overrides,
        )
        retry_assistant_id = str(retry_assistant_message["id"]) if retry_assistant_message is not None else None
        # Exclude error rows and orphan/crashed streaming rows so stale incomplete turns never poison context.
        window = self.settings.llm_context_window_messages
        usable_history = [
            m
            for m in existing_messages
            if m["role"] in {"user", "assistant"}
            and str(m.get("id")) != retry_assistant_id
            and str(m.get("content") or "").strip()
            and m.get("status") not in {"error", "streaming"}
        ][-window:]

        latest_user_prompt = ""
        for m in reversed(usable_history):
            if m["role"] == "user":
                latest_user_prompt = str(m["content"])
                break

        prior_assistant_text = ""
        for m in reversed(usable_history[:-1]):
            if m["role"] == "assistant":
                prior_assistant_text = str(m.get("content") or "")
                break

        has_prior_turns = any(m["role"] == "assistant" for m in usable_history[:-1])
        is_followup = is_contextual_followup(latest_user_prompt, prior_assistant_text)

        filtered_history = usable_history
        effective_system_prompt = system_prompt
        if has_prior_turns and not is_followup:
            effective_system_prompt = system_prompt + TOPIC_SHIFT_SYSTEM_ADDENDUM
            kept: list[dict[str, Any]] = []
            idx = 0
            last_idx = len(usable_history) - 1
            while idx < len(usable_history):
                msg = usable_history[idx]
                if idx == last_idx:
                    kept.append(msg)
                    idx += 1
                    continue
                if (
                    msg["role"] == "user"
                    and idx + 1 < last_idx
                    and usable_history[idx + 1]["role"] == "assistant"
                    and isinstance((usable_history[idx + 1].get("metadata") or {}).get("web_search"), dict)
                    and usable_history[idx + 1]["metadata"]["web_search"].get("status") == "grounded"
                ):
                    idx += 2
                    continue
                if (
                    msg["role"] == "assistant"
                    and isinstance((msg.get("metadata") or {}).get("web_search"), dict)
                    and msg["metadata"]["web_search"].get("status") == "grounded"
                ):
                    idx += 1
                    continue
                kept.append(msg)
                idx += 1
            filtered_history = kept

        voice_cfg = resolve_effective_voice_config(
            settings=self.settings,
            profile=profile,
            request_voice_language=voice_language,
        )
        lang_profile = analyze_multilingual_turn(latest_user_prompt, filtered_history)

        voice_detected_style = lang_profile.style_label
        if (
            voice_mode
            and voice_cfg.voice_auto_detect
            and not lang_profile.preferred_response_language
            and (stt_language_code is not None or stt_language_probability is not None)
        ):
            voice_detected_style, _ = classify_voice_transcript(
                latest_user_prompt,
                stt_language_code=stt_language_code,
                stt_probability=stt_language_probability,
            )

        is_custom_system_override = system_prompt != self.settings.llm_default_system_prompt
        needs_multilingual_guidance = (
            lang_profile.style_label != "english"
            or voice_detected_style != "english"
            or lang_profile.switched_language
            or bool(lang_profile.preferred_response_language)
        )
        if not is_custom_system_override or needs_multilingual_guidance:
            effective_system_prompt = f"{effective_system_prompt}{lang_profile.to_system_guidance()}"

        if voice_mode:
            if lang_profile.preferred_response_language:
                target_voice_style = lang_profile.preferred_response_language.lower()
                explicit_override = True
            elif voice_cfg.voice_language != "auto":
                target_voice_style = voice_cfg.voice_language
                explicit_override = True
            elif voice_cfg.voice_auto_detect:
                target_voice_style = voice_detected_style
                explicit_override = False
            else:
                target_voice_style = (
                    lang_profile.style_label if lang_profile.style_label != "english" else "english"
                )
                explicit_override = False

            effective_system_prompt = (
                f"{effective_system_prompt}"
                f"{build_voice_style_guidance(target_voice_style, explicit_override=explicit_override)}"
            )

        is_image_intent = bool(
            self.settings.feature_image_generation
            and self.image_service is not None
            and self.image_storage is not None
            and is_image_generation_request(latest_user_prompt)
        )

        profile_settings = profile.get("settings") if isinstance(profile.get("settings"), dict) else {}
        memory_pref = profile_settings.get("memory_enabled")
        user_wants_memory = True if memory_pref is None else bool(memory_pref)
        if model_overrides is not None and model_overrides.memory_enabled is not None:
            user_wants_memory = bool(model_overrides.memory_enabled)

        document_citations: list[dict[str, Any]] = []
        if not is_image_intent and latest_user_prompt.strip():
            memories, doc_matches, document_citations = await self._retrieve_chat_context(
                user,
                latest_user_prompt,
                user_wants_memory=user_wants_memory,
                enable_rag=True,
            )
            if memories:
                mem_block = format_memories_prompt_block(memories)
                if mem_block:
                    effective_system_prompt = f"{effective_system_prompt}{mem_block}"
            if doc_matches:
                doc_block = format_documents_prompt_block(doc_matches)
                if doc_block:
                    effective_system_prompt = f"{effective_system_prompt}{doc_block}"

        llm_messages: list[dict[str, str]] = [{"role": "system", "content": effective_system_prompt}]
        for m in filtered_history:
            llm_messages.append({"role": m["role"], "content": m["content"]})

        placeholder_model = self.settings.image_model if is_image_intent else model
        assistant_meta = _build_assistant_metadata(
            client_message_id,
            document_citations=document_citations or None,
        )
        if retry_assistant_message is not None:
            assistant_placeholder = await self.db.update_message(
                user,
                str(retry_assistant_message["id"]),
                {
                    "content": "",
                    "status": "streaming",
                    "model": placeholder_model,
                    "metadata": assistant_meta or {},
                },
            )
        else:
            assistant_placeholder = await self.db.create_message(
                user,
                conversation_id=conversation_id,
                role="assistant",
                content="",
                status="streaming",
                model=placeholder_model,
                metadata=assistant_meta,
            )

        web_search_pref = profile_settings.get("web_search_enabled")
        user_wants_search = True if web_search_pref is None else bool(web_search_pref)
        if request_web_search is not None:
            user_wants_search = request_web_search

        web_search_provider = self.settings.web_search_provider.strip().lower()
        use_tavily = web_search_provider == "tavily"
        enable_web_search = bool(
            not is_image_intent
            and self.settings.feature_web_search
            and user_wants_search
            and (use_tavily or provider.id == "gemini")
        )

        prior_used_search = False
        for m in reversed(usable_history):
            if m["role"] == "assistant":
                ws = (m.get("metadata") or {}).get("web_search")
                if isinstance(ws, dict) and ws.get("status") == "grounded":
                    prior_used_search = True
                break

        if reserve_pending_key:
            active_streams.reserve_pending(user.id, conversation_id, str(assistant_placeholder["id"]))

        return {
            "conversation": conversation,
            "user_message": user_message,
            "assistant_message": assistant_placeholder,
            "provider": provider,
            "model": placeholder_model,
            "temperature": temperature,
            "max_tokens": max_tokens,
            "llm_messages": llm_messages,
            "enable_web_search": enable_web_search,
            "use_tavily": bool(use_tavily and enable_web_search),
            "prior_used_search": prior_used_search,
            "latest_user_prompt": latest_user_prompt,
            "is_image_generation": is_image_intent,
            "client_message_id": client_message_id,
            "document_citations": document_citations or None,
        }

    async def edit_and_prepare_turn(
        self,
        user: AuthenticatedUser,
        req: ChatEditRequest,
    ) -> dict[str, Any]:
        """Update an existing user message, delete subsequent messages, and prepare regeneration in-place."""
        cleaned_content = (req.content or "").strip()
        if not cleaned_content:
            raise AppError(status_code=422, code="empty_message", message="Message content cannot be empty.")

        conversation_id = str(req.conversation_id)
        target_message_id = str(req.message_id)

        if active_streams.is_conversation_busy(user.id, conversation_id):
            raise AppError(
                status_code=409,
                code="stream_in_progress",
                message="A response is already being generated for this conversation.",
            )
        active_streams.begin_prepare(user.id, conversation_id)
        try:
            profile, conversation, existing_messages = await asyncio.gather(
                self.db.get_or_create_profile(user),
                self.db.get_conversation(user, conversation_id),
                self.db.list_messages(user, conversation_id, limit=200),
            )

            target_idx: int | None = None
            for idx, msg in enumerate(existing_messages):
                if str(msg["id"]) == target_message_id:
                    target_idx = idx
                    break
            if target_idx is None:
                raise AppError(status_code=404, code="not_found", message="Message not found.")

            target_msg = existing_messages[target_idx]
            if target_msg.get("role") != "user":
                raise AppError(
                    status_code=400,
                    code="invalid_edit_target",
                    message="Only user messages can be edited.",
                )

            subsequent = existing_messages[target_idx + 1 :]
            if subsequent:
                first_sub_ts = str(subsequent[0].get("created_at") or "")
                target_ts = str(target_msg.get("created_at") or "")
                if first_sub_ts and target_ts and first_sub_ts > target_ts:
                    await self.db.delete_messages_from(user, conversation_id, first_sub_ts)
                else:
                    for sub_msg in subsequent:
                        await self.db.delete_message(user, str(sub_msg["id"]))

            msg_updates: dict[str, Any] = {"content": cleaned_content, "status": "completed"}
            if req.client_message_id:
                existing_meta = dict(target_msg["metadata"]) if isinstance(target_msg.get("metadata"), dict) else {}
                existing_meta["client_message_id"] = req.client_message_id
                msg_updates["metadata"] = existing_meta
            updated_user_message = await self.db.update_message(user, target_message_id, msg_updates)

            truncated_history = existing_messages[:target_idx] + [updated_user_message]
            return await self._build_prepared_turn(
                user=user,
                profile=profile,
                conversation=conversation,
                existing_messages=truncated_history,
                user_message=updated_user_message,
                retry_assistant_message=None,
                model_overrides=req.model_overrides,
                request_web_search=req.web_search,
                voice_mode=req.voice_mode,
                voice_language=req.voice_language,
                stt_language_code=req.stt_language_code,
                stt_language_probability=req.stt_language_probability,
                client_message_id=req.client_message_id,
                reserve_pending_key=True,
            )
        finally:
            active_streams.end_prepare(user.id, conversation_id)

    @staticmethod
    def _find_client_message_pair(
        messages: list[dict[str, Any]],
        client_message_id: str,
    ) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
        user_idx: int | None = None
        matched_assistant: dict[str, Any] | None = None
        for idx, msg in enumerate(messages):
            meta = msg.get("metadata") if isinstance(msg.get("metadata"), dict) else {}
            if meta.get("client_message_id") != client_message_id:
                continue
            if msg.get("role") == "user":
                user_idx = idx
            elif msg.get("role") == "assistant":
                matched_assistant = msg

        if matched_assistant is None and user_idx is not None and user_idx + 1 < len(messages):
            next_msg = messages[user_idx + 1]
            if next_msg.get("role") == "assistant":
                matched_assistant = next_msg

        matched_user = messages[user_idx] if user_idx is not None else None
        return matched_user, matched_assistant

    async def prepare_turn(
        self,
        user: AuthenticatedUser,
        req: ChatStreamRequest,
    ) -> dict[str, Any]:
        """Validate request, resolve conversation/history, persist user/placeholder messages."""
        if not req.regenerate and (not req.content or not req.content.strip()):
            raise AppError(status_code=422, code="empty_message", message="Message content cannot be empty.")
        if req.conversation_id is None and req.regenerate:
            raise AppError(
                status_code=400,
                code="invalid_regenerate",
                message="Cannot regenerate without an existing conversation.",
            )

        client_message_id = req.client_message_id
        req_conv_id = str(req.conversation_id) if req.conversation_id is not None else None
        prior_idempotency: IdempotencyEntry | None = None
        claimed_idempotency = False
        locked_conv_key: tuple[str, str] | None = None

        if client_message_id:
            cached = active_streams.get_idempotency(user.id, client_message_id)
            if cached is not None:
                if cached.status == "in_flight":
                    raise AppError(
                        status_code=409,
                        code="duplicate_request",
                        message="A request with this client_message_id is already in progress.",
                    )
                if (
                    cached.status in {"completed", "stopped"}
                    and cached.conversation is not None
                    and cached.assistant_message is not None
                ):
                    if req_conv_id is not None and str(cached.conversation["id"]) != req_conv_id:
                        raise AppError(
                            status_code=409,
                            code="duplicate_request",
                            message="This client_message_id belongs to a different conversation.",
                        )
                    return {
                        "idempotent_replay": True,
                        "conversation": copy.deepcopy(cached.conversation),
                        "user_message": copy.deepcopy(cached.user_message),
                        "assistant_message": copy.deepcopy(cached.assistant_message),
                    }
                prior_idempotency = cached
            active_streams.mark_idempotency_in_flight(user.id, client_message_id)
            claimed_idempotency = True

        try:
            if req_conv_id is not None:
                if active_streams.is_conversation_busy(user.id, req_conv_id):
                    raise AppError(
                        status_code=409,
                        code="stream_in_progress",
                        message="A response is already being generated for this conversation.",
                    )
                active_streams.begin_prepare(user.id, req_conv_id)
                locked_conv_key = (user.id, req_conv_id)

            conversation: dict[str, Any]
            existing_messages: list[dict[str, Any]]
            profile: dict[str, Any]
            reuse_user_message: dict[str, Any] | None = None
            retry_assistant_message: dict[str, Any] | None = None

            history_fetch_limit = (
                200 if req.regenerate else min(200, max(40, self.settings.llm_context_window_messages * 2))
            )
            if (
                prior_idempotency is not None
                and prior_idempotency.status == "error"
                and prior_idempotency.conversation is not None
            ):
                conversation_id = str(prior_idempotency.conversation["id"])
                if req_conv_id is not None and req_conv_id != conversation_id:
                    raise AppError(
                        status_code=409,
                        code="duplicate_request",
                        message="This client_message_id belongs to a different conversation.",
                    )
                if locked_conv_key is None:
                    if active_streams.is_conversation_busy(user.id, conversation_id):
                        raise AppError(
                            status_code=409,
                            code="stream_in_progress",
                            message="A response is already being generated for this conversation.",
                        )
                    active_streams.begin_prepare(user.id, conversation_id)
                    locked_conv_key = (user.id, conversation_id)
                profile, conversation, existing_messages = await asyncio.gather(
                    self.db.get_or_create_profile(user),
                    self.db.get_conversation(user, conversation_id),
                    self.db.list_messages(user, conversation_id, limit=history_fetch_limit),
                )
            elif req_conv_id is None:
                if client_message_id:
                    profile, matched_msgs = await asyncio.gather(
                        self.db.get_or_create_profile(user),
                        self.db.find_messages_by_client_message_id(user, client_message_id),
                    )
                    if matched_msgs:
                        conversation_id = str(matched_msgs[0]["conversation_id"])
                        if active_streams.is_conversation_busy(user.id, conversation_id):
                            raise AppError(
                                status_code=409,
                                code="stream_in_progress",
                                message="A response is already being generated for this conversation.",
                            )
                        active_streams.begin_prepare(user.id, conversation_id)
                        locked_conv_key = (user.id, conversation_id)
                        conversation, existing_messages = await asyncio.gather(
                            self.db.get_conversation(user, conversation_id),
                            self.db.list_messages(user, conversation_id, limit=history_fetch_limit),
                        )
                    else:
                        initial_title = derive_conversation_title(req.content or "New Chat")
                        conversation = await self.db.create_conversation(user, title=initial_title)
                        conversation_id = str(conversation["id"])
                        existing_messages = []
                else:
                    # Fast path for new conversations without client_message_id: skip list_messages RTT.
                    initial_title = derive_conversation_title(req.content or "New Chat")
                    profile, conversation = await asyncio.gather(
                        self.db.get_or_create_profile(user),
                        self.db.create_conversation(user, title=initial_title),
                    )
                    conversation_id = str(conversation["id"])
                    existing_messages = []
            else:
                conversation_id = req_conv_id
                profile, conversation, existing_messages = await asyncio.gather(
                    self.db.get_or_create_profile(user),
                    self.db.get_conversation(user, conversation_id),
                    self.db.list_messages(user, conversation_id, limit=history_fetch_limit),
                )

            if client_message_id and existing_messages:
                matched_user, matched_assistant = self._find_client_message_pair(
                    existing_messages, client_message_id
                )
                if matched_assistant is not None:
                    asst_status = str(matched_assistant.get("status") or "")
                    if asst_status in {"completed", "stopped"}:
                        active_streams.set_idempotency_result(
                            user.id,
                            client_message_id,
                            status=asst_status,
                            conversation=conversation,
                            user_message=matched_user,
                            assistant_message=matched_assistant,
                        )
                        claimed_idempotency = False
                        return {
                            "idempotent_replay": True,
                            "conversation": copy.deepcopy(conversation),
                            "user_message": copy.deepcopy(matched_user),
                            "assistant_message": copy.deepcopy(matched_assistant),
                        }
                    if asst_status == "streaming" and active_streams.get(str(matched_assistant["id"])) is not None:
                        raise AppError(
                            status_code=409,
                            code="duplicate_request",
                            message="A request with this client_message_id is already in progress.",
                        )
                    if not req.regenerate:
                        reuse_user_message = matched_user
                        retry_assistant_message = matched_assistant
                elif matched_user is not None and not req.regenerate:
                    reuse_user_message = matched_user

            user_message: dict[str, Any] | None = None

            if req.regenerate:
                if not existing_messages:
                    raise AppError(
                        status_code=400,
                        code="nothing_to_regenerate",
                        message="There are no messages to regenerate in this conversation.",
                    )

                target_idx: int | None = None
                if req.target_message_id is not None:
                    target_id_str = str(req.target_message_id)
                    for idx, msg in enumerate(existing_messages):
                        if str(msg["id"]) == target_id_str:
                            if msg["role"] != "assistant":
                                raise AppError(
                                    status_code=400,
                                    code="invalid_regenerate_target",
                                    message="Only assistant responses can be regenerated.",
                                )
                            target_idx = idx
                            break
                    if target_idx is None:
                        raise AppError(status_code=404, code="not_found", message="Target message not found.")
                elif existing_messages[-1]["role"] == "assistant":
                    target_idx = len(existing_messages) - 1

                if target_idx is not None:
                    cutoff_msg = existing_messages[target_idx]
                    await self.db.delete_messages_from(user, conversation_id, str(cutoff_msg["created_at"]))
                    existing_messages = existing_messages[:target_idx]

                if not any(m["role"] == "user" for m in existing_messages):
                    raise AppError(
                        status_code=400,
                        code="nothing_to_regenerate",
                        message="No user prompt found to regenerate from.",
                    )
            elif reuse_user_message is not None:
                user_message = reuse_user_message
            else:
                user_metadata = {"client_message_id": client_message_id} if client_message_id else None
                new_title = (
                    derive_conversation_title(req.content or "New Chat")
                    if (conversation.get("title") == "New Chat" and not existing_messages)
                    else "New Chat"
                )
                if new_title != "New Chat":
                    conversation, user_message = await asyncio.gather(
                        self.db.update_conversation(user, conversation_id, {"title": new_title}),
                        self.db.create_message(
                            user,
                            conversation_id=conversation_id,
                            role="user",
                            content=req.content or "",
                            status="completed",
                            metadata=user_metadata,
                        ),
                    )
                else:
                    user_message = await self.db.create_message(
                        user,
                        conversation_id=conversation_id,
                        role="user",
                        content=req.content or "",
                        status="completed",
                        metadata=user_metadata,
                    )
                existing_messages.append(user_message)

            return await self._build_prepared_turn(
                user=user,
                profile=profile,
                conversation=conversation,
                existing_messages=existing_messages,
                user_message=user_message,
                retry_assistant_message=retry_assistant_message,
                model_overrides=req.model_overrides,
                request_web_search=req.web_search,
                voice_mode=req.voice_mode,
                voice_language=req.voice_language,
                stt_language_code=req.stt_language_code,
                stt_language_probability=req.stt_language_probability,
                client_message_id=client_message_id,
                reserve_pending_key=(req_conv_id is not None or locked_conv_key is not None),
            )
        except BaseException as exc:
            if claimed_idempotency and client_message_id:
                if isinstance(exc, AppError) and exc.status_code == 404:
                    active_streams.restore_idempotency(user.id, client_message_id, None)
                else:
                    active_streams.restore_idempotency(user.id, client_message_id, prior_idempotency)
            raise
        finally:
            if locked_conv_key is not None:
                active_streams.end_prepare(*locked_conv_key)

    async def complete_turn(
        self,
        user: AuthenticatedUser,
        req: ChatStreamRequest,
    ) -> dict[str, Any]:
        """Run a full chat turn synchronously (non-SSE) and return {conversation, user_message, assistant_message}."""
        prepared = await self.prepare_turn(user, req)
        if prepared.get("idempotent_replay"):
            return {
                "conversation": prepared["conversation"],
                "user_message": prepared["user_message"],
                "assistant_message": prepared["assistant_message"],
            }

        conversation = prepared["conversation"]
        user_message = prepared["user_message"]
        assistant_message = prepared["assistant_message"]

        async for ev_name, ev_payload in self._run_turn_events(user, prepared, raise_on_error=True):
            if ev_name == "done" and ev_payload and "message" in ev_payload:
                assistant_message = ev_payload["message"]

        return {
            "conversation": conversation,
            "user_message": user_message,
            "assistant_message": assistant_message,
        }

    async def stream_events(
        self,
        user: AuthenticatedUser,
        prepared: dict[str, Any],
    ) -> AsyncGenerator[str, None]:
        """Stream SSE-formatted frames for a prepared turn, including keep-alive heartbeats."""
        async for ev_name, ev_payload in self._run_turn_events(user, prepared, raise_on_error=False):
            if ev_name == "keepalive":
                yield ": keep-alive\n\n"
            else:
                yield _sse_event(ev_name, ev_payload or {})

    async def _run_turn_events(
        self,
        user: AuthenticatedUser,
        prepared: dict[str, Any],
        *,
        raise_on_error: bool,
    ) -> AsyncGenerator[tuple[str, dict[str, Any] | None], None]:
        conversation = prepared["conversation"]
        user_message = prepared["user_message"]
        assistant_message = prepared["assistant_message"]

        if prepared.get("idempotent_replay"):
            yield (
                "meta",
                {
                    "conversation": conversation,
                    "user_message": user_message,
                    "assistant_message": assistant_message,
                },
            )
            asst_meta = assistant_message.get("metadata") if isinstance(assistant_message.get("metadata"), dict) else {}
            if asst_meta.get("document_citations"):
                yield (
                    "document_citations",
                    {
                        "message_id": str(assistant_message["id"]),
                        "citations": list(asst_meta["document_citations"]),
                    },
                )
            if isinstance(asst_meta.get("generated_image"), dict):
                yield (
                    "image_status",
                    {
                        "message_id": str(assistant_message["id"]),
                        "status": "completed",
                        "message": "Image generated.",
                        "image": asst_meta["generated_image"],
                    },
                )
            elif isinstance(asst_meta.get("web_search"), dict):
                ws = asst_meta["web_search"]
                if ws.get("status") in {"grounded", "unavailable", "quota_exhausted"}:
                    yield (
                        "search_status",
                        {
                            "message_id": str(assistant_message["id"]),
                            "status": ws.get("status"),
                            "message": ws.get("error") or "Web search completed.",
                            "queries": list(ws.get("queries") or []),
                            "sources": list(ws.get("sources") or []),
                        },
                    )
            content = str(assistant_message.get("content") or "")
            if content:
                yield ("delta", {"message_id": str(assistant_message["id"]), "text": content})
            yield (
                "done",
                {
                    "message": assistant_message,
                    "status": assistant_message.get("status") or "completed",
                },
            )
            return

        message_id = str(assistant_message["id"])
        conversation_id = str(conversation["id"])
        initial_model = str(prepared.get("model") or "") or None
        client_message_id = prepared.get("client_message_id")

        document_citations = prepared.get("document_citations")
        entry = active_streams.register(
            message_id,
            user.id,
            conversation_id,
            initial_model=initial_model,
            client_message_id=client_message_id,
            conversation=conversation,
            user_message=user_message,
        )
        if document_citations:
            entry.document_citations = list(document_citations)

        yield (
            "meta",
            {
                "conversation": conversation,
                "user_message": user_message,
                "assistant_message": assistant_message,
            },
        )
        if entry.document_citations:
            yield (
                "document_citations",
                {
                    "message_id": message_id,
                    "citations": list(entry.document_citations),
                },
            )

        last_flush_len = 0
        llm_messages = [dict(m) for m in prepared["llm_messages"]]
        enable_web_search = bool(prepared.get("enable_web_search", False))
        use_tavily = bool(prepared.get("use_tavily", False))
        prior_used_search = bool(prepared.get("prior_used_search", False))
        latest_user_prompt = str(prepared.get("latest_user_prompt") or "")
        tavily_meta: dict[str, Any] | None = None

        def _record_idempotency(status: str, saved_msg: dict[str, Any] | None = None) -> None:
            if not client_message_id:
                return
            model_override = entry.model if (entry.model and entry.model != initial_model) else None
            msg_snapshot = saved_msg or entry.saved_message or {
                **assistant_message,
                "content": entry.content,
                "status": status,
                "model": model_override or assistant_message.get("model"),
            }
            active_streams.set_idempotency_result(
                user.id,
                client_message_id,
                status=status,
                conversation=conversation,
                user_message=user_message,
                assistant_message=msg_snapshot,
            )

        async def _flush_partial(snapshot: str) -> None:
            if entry.finalized or entry.stop_event.is_set():
                return
            try:
                await self.db.update_message(user, message_id, {"content": snapshot})
            except Exception:
                pass

        async def _finalize_success(
            final_status: str,
            *,
            model_name: str | None = None,
            generated_image_meta: dict[str, Any] | None = None,
        ) -> dict[str, Any]:
            if model_name:
                entry.model = model_name
            async with entry.finalize_lock:
                if entry.finalized:
                    saved = entry.saved_message or {
                        **assistant_message,
                        "content": entry.content,
                        "status": entry.status,
                    }
                    _record_idempotency(str(saved.get("status") or entry.status), saved)
                    return saved

                await _cancel_entry_flush(entry)
                entry.status = final_status
                entry.finalized = True
                updates: dict[str, Any] = {"content": entry.content, "status": final_status}
                if entry.model and entry.model != initial_model:
                    updates["model"] = entry.model
                merged_meta = _build_assistant_metadata(
                    client_message_id,
                    web_search=entry.web_search_meta if generated_image_meta is None else None,
                    generated_image=generated_image_meta,
                    document_citations=entry.document_citations,
                )
                if merged_meta is not None:
                    updates["metadata"] = merged_meta
                try:
                    saved = await asyncio.shield(self.db.update_message(user, message_id, updates))
                except asyncio.CancelledError:
                    _record_idempotency(final_status)
                    raise
                except Exception:
                    entry.finalized = False
                    raise
                entry.saved_message = saved
                _record_idempotency(final_status, saved)
                return saved

        event_queue: asyncio.Queue[tuple[str, Any]] = asyncio.Queue()

        async def _pump_turn_events() -> None:
            nonlocal enable_web_search, tavily_meta
            try:
                if prepared.get("is_image_generation") and self.image_service is not None and self.image_storage is not None:
                    await event_queue.put(
                        (
                            "image_status",
                            {
                                "message_id": message_id,
                                "status": "generating",
                                "message": "Generating image...",
                            },
                        )
                    )
                    stopped, generated = await _await_with_stop(
                        self.image_service.generate_image(
                            prompt=latest_user_prompt,
                            aspect_ratio="1:1",
                        ),
                        entry.stop_event,
                    )
                    if stopped or entry.stop_event.is_set():
                        await event_queue.put(("stopped", getattr(generated, "model", None) or initial_model))
                        return
                    entry.model = generated.model

                    stopped, row = await _await_with_stop(
                        self.image_storage.save_image(
                            user,
                            data=generated.data,
                            mime_type=generated.mime_type,
                            prompt=latest_user_prompt,
                            model=generated.model,
                            image_type="generated",
                            aspect_ratio="1:1",
                            conversation_id=conversation_id,
                        ),
                        entry.stop_event,
                    )
                    if stopped or entry.stop_event.is_set():
                        await event_queue.put(("stopped", generated.model))
                        return

                    stopped, hydrated = await _await_with_stop(
                        self.image_storage.hydrate_response(
                            user,
                            row,
                            caption=generated.caption,
                        ),
                        entry.stop_event,
                    )
                    if stopped or entry.stop_event.is_set():
                        await event_queue.put(("stopped", generated.model))
                        return

                    stored_image_meta = hydrated.model_dump(
                        mode="json",
                        exclude={"conversation", "user_message", "assistant_message"},
                    )
                    await event_queue.put(
                        (
                            "image_done",
                            {
                                "content": (generated.caption or "").strip(),
                                "model": generated.model,
                                "image_meta": stored_image_meta,
                            },
                        )
                    )
                    return

                if use_tavily:
                    if should_use_google_search(latest_user_prompt, prior_used_search=prior_used_search):
                        await event_queue.put(
                            (
                                "search_status",
                                {
                                    "message_id": message_id,
                                    "status": "searching",
                                    "message": "Searching the web...",
                                    "queries": [],
                                    "sources": [],
                                },
                            )
                        )
                        if entry.stop_event.is_set():
                            await event_queue.put(("stopped", entry.model or initial_model))
                            return

                        if self.web_search_service is None:
                            err_msg = "Web search temporarily unavailable (search client is not configured)."
                            tavily_meta = {
                                "status": "unavailable",
                                "queries": [],
                                "sources": [],
                                "error": err_msg,
                            }
                            entry.web_search_meta = tavily_meta
                            llm_messages[0]["content"] = (
                                llm_messages[0]["content"]
                                + SEARCH_FALLBACK_SYSTEM_ADDENDUM.format(reason=err_msg)
                            )
                            await event_queue.put(
                                (
                                    "search_status",
                                    {
                                        "message_id": message_id,
                                        "status": "unavailable",
                                        "message": err_msg,
                                        "queries": [],
                                        "sources": [],
                                    },
                                )
                            )
                        else:
                            history_for_query = [
                                m for m in llm_messages if m.get("role") in {"user", "assistant"}
                            ]
                            search_query = build_contextual_search_query(latest_user_prompt, history_for_query)
                            stopped, search_result = await _await_with_stop(
                                self.web_search_service.search(search_query),
                                entry.stop_event,
                            )
                            if stopped or entry.stop_event.is_set():
                                await event_queue.put(("stopped", entry.model or initial_model))
                                return

                            if search_result.ok:
                                tavily_meta = {
                                    "status": "grounded",
                                    "queries": list(search_result.queries),
                                    "sources": list(search_result.sources),
                                }
                                entry.web_search_meta = tavily_meta
                                llm_messages[0]["content"] = (
                                    llm_messages[0]["content"] + search_result.snippets_context
                                )
                                await event_queue.put(
                                    (
                                        "search_status",
                                        {
                                            "message_id": message_id,
                                            "status": "grounded",
                                            "message": "Web search completed.",
                                            "queries": list(search_result.queries),
                                            "sources": list(search_result.sources),
                                        },
                                    )
                                )
                            else:
                                err_msg = search_result.error_message or "Web search temporarily unavailable."
                                tavily_meta = {
                                    "status": search_result.status,
                                    "queries": list(search_result.queries),
                                    "sources": [],
                                    "error": err_msg,
                                }
                                entry.web_search_meta = tavily_meta
                                llm_messages[0]["content"] = (
                                    llm_messages[0]["content"]
                                    + SEARCH_FALLBACK_SYSTEM_ADDENDUM.format(reason=err_msg)
                                )
                                await event_queue.put(
                                    (
                                        "search_status",
                                        {
                                            "message_id": message_id,
                                            "status": search_result.status,
                                            "message": err_msg,
                                            "queries": list(search_result.queries),
                                            "sources": [],
                                        },
                                    )
                                )
                    else:
                        tavily_meta = {
                            "status": "direct",
                            "queries": [],
                            "sources": [],
                        }
                        entry.web_search_meta = tavily_meta

                    # Disable Gemini's built-in GoogleSearch tool when Tavily handled web search
                    enable_web_search = False

                if entry.stop_event.is_set():
                    await event_queue.put(("stopped", entry.model or initial_model))
                    return

                async for ev in self.llm.stream_completion(
                    provider=prepared["provider"],
                    model=prepared["model"],
                    messages=llm_messages,
                    temperature=prepared["temperature"],
                    max_tokens=prepared["max_tokens"],
                    stop_event=entry.stop_event,
                    enable_web_search=enable_web_search,
                    prior_used_search=prior_used_search,
                ):
                    if ev.type in {"retry", "done"} and ev.model:
                        entry.model = ev.model
                    await event_queue.put(("llm", ev))
            except BaseException as exc:
                await event_queue.put(("exc", exc))
            finally:
                await event_queue.put(("eof", None))

        async def _handle_terminal_error(
            error_code: str,
            stored_error_message: str,
            public_error_message: str,
            app_exc: AppError | None = None,
        ) -> tuple[str, dict[str, Any]] | None:
            already_finalized = entry.finalized
            if not already_finalized:
                entry.status = "error"
                entry.finalized = True
                _record_idempotency("error")
            await asyncio.shield(_cancel_entry_flush(entry))
            if not already_finalized:
                err_meta = _build_assistant_metadata(
                    client_message_id,
                    web_search=entry.web_search_meta,
                    document_citations=entry.document_citations,
                    error_info={"error_code": error_code, "error_message": stored_error_message},
                )
                model_override = entry.model if (entry.model and entry.model != initial_model) else None
                saved = await asyncio.shield(
                    self._safe_finalize(
                        user,
                        message_id,
                        entry.content,
                        "error",
                        err_meta,
                        model=model_override,
                    )
                )
                if saved is not None:
                    entry.saved_message = saved
                    _record_idempotency("error", saved)

            if already_finalized and entry.status == "stopped":
                if raise_on_error:
                    return None
                saved_stop = entry.saved_message or {
                    **assistant_message,
                    "content": entry.content,
                    "status": "stopped",
                }
                return ("done", {"message": saved_stop, "status": "stopped"})

            if raise_on_error:
                if app_exc is not None:
                    raise app_exc
                raise AppError(status_code=502, code=error_code, message=public_error_message)

            return (
                "error",
                {
                    "code": error_code,
                    "message": public_error_message,
                    "message_id": message_id,
                    "partial_content": entry.content,
                },
            )

        pump_task = asyncio.create_task(_pump_turn_events())
        keepalive_timeout = max(0.01, float(STREAM_KEEPALIVE_INTERVAL_SECONDS))
        try:
            try:
                while True:
                    try:
                        kind, payload = await asyncio.wait_for(event_queue.get(), timeout=keepalive_timeout)
                    except asyncio.TimeoutError:
                        # Keep proxy/Render SSE connections alive across slow image gen, Tavily search, and LLM stalls.
                        yield ("keepalive", None)
                        continue

                    if kind == "eof":
                        break
                    if kind == "exc":
                        raise payload
                    if kind == "image_status":
                        yield ("image_status", payload)
                        continue
                    if kind == "search_status":
                        yield ("search_status", payload)
                        continue
                    if kind == "stopped":
                        saved = await _finalize_success("stopped", model_name=payload)
                        yield ("done", {"message": saved, "status": str(saved.get("status") or "stopped")})
                        return
                    if kind == "image_done":
                        if entry.stop_event.is_set() or (entry.finalized and entry.status == "stopped"):
                            saved = await _finalize_success("stopped", model_name=payload.get("model"))
                            yield ("done", {"message": saved, "status": str(saved.get("status") or "stopped")})
                            return
                        entry.content = str(payload.get("content") or "")
                        image_meta = payload["image_meta"]
                        saved = await _finalize_success(
                            "completed",
                            model_name=payload.get("model"),
                            generated_image_meta=image_meta,
                        )
                        yield (
                            "image_status",
                            {
                                "message_id": message_id,
                                "status": "completed",
                                "message": "Image generated.",
                                "image": image_meta,
                            },
                        )
                        yield ("done", {"message": saved, "status": str(saved.get("status") or "completed")})
                        return

                    event = payload
                    if event.type == "retry":
                        retry_payload: dict[str, Any] = {
                            "attempt": event.attempt,
                            "max_attempts": event.max_attempts,
                            "retry_after": event.retry_after,
                            "reason": event.reason,
                        }
                        if event.model:
                            entry.model = event.model
                            retry_payload["model"] = event.model
                        yield ("retry", retry_payload)
                    elif event.type == "search_status":
                        if event.search_status == "grounded":
                            entry.web_search_meta = {
                                "status": "grounded",
                                "queries": list(event.search_queries),
                                "sources": list(event.sources),
                            }
                        elif event.search_status in {"unavailable", "quota_exhausted"}:
                            entry.web_search_meta = {
                                "status": event.search_status,
                                "queries": [],
                                "sources": [],
                                "error": event.search_error,
                            }
                        yield (
                            "search_status",
                            {
                                "message_id": message_id,
                                "status": event.search_status,
                                "message": event.text or event.search_error,
                                "queries": list(event.search_queries),
                                "sources": list(event.sources),
                            },
                        )
                    elif event.type == "delta":
                        if entry.stop_event.is_set() or entry.finalized:
                            continue
                        entry.content += event.text
                        yield ("delta", {"message_id": message_id, "text": event.text})

                        # Checkpoint partial text asynchronously without blocking SSE token delivery
                        if len(entry.content) - last_flush_len >= 600 and (
                            entry.flush_task is None or entry.flush_task.done()
                        ):
                            entry.flush_task = asyncio.create_task(_flush_partial(entry.content))
                            last_flush_len = len(entry.content)

                    elif event.type == "done":
                        if tavily_meta is not None:
                            entry.web_search_meta = tavily_meta
                        elif event.search_status in {"grounded", "unavailable", "quota_exhausted", "direct"}:
                            ws_payload: dict[str, Any] = {
                                "status": event.search_status,
                                "queries": list(event.search_queries),
                                "sources": list(event.sources),
                            }
                            if event.search_error:
                                ws_payload["error"] = event.search_error
                            entry.web_search_meta = ws_payload

                        final_status = (
                            "stopped"
                            if (entry.stop_event.is_set() or event.finish_reason == "stopped")
                            else "completed"
                        )
                        saved = await _finalize_success(final_status, model_name=event.model)
                        yield (
                            "done",
                            {
                                "message": saved,
                                "status": str(saved.get("status") or final_status),
                            },
                        )
                        return

                # Stream hit EOF without an explicit "done" event; finalize cleanly.
                final_status = "stopped" if entry.stop_event.is_set() else "completed"
                saved = await _finalize_success(final_status)
                yield ("done", {"message": saved, "status": str(saved.get("status") or final_status)})
                return
            finally:
                if not pump_task.done():
                    pump_task.cancel()
                    try:
                        await pump_task
                    except (asyncio.CancelledError, Exception):
                        pass

        except AppError as exc:
            outcome = await _handle_terminal_error(exc.code, exc.message, exc.message, app_exc=exc)
            if outcome is not None:
                yield outcome
        except asyncio.CancelledError:
            # Mark stopped & finalized atomically BEFORE awaiting flush cancellation so repeated cancels cannot misclassify.
            already_finalized = entry.finalized
            if not already_finalized:
                entry.stop_event.set()
                entry.status = "stopped"
                entry.finalized = True
                _record_idempotency("stopped")
            await asyncio.shield(_cancel_entry_flush(entry))
            if not already_finalized:
                meta = _build_assistant_metadata(
                    client_message_id,
                    web_search=entry.web_search_meta,
                    document_citations=entry.document_citations,
                )
                model_override = entry.model if (entry.model and entry.model != initial_model) else None
                saved = await asyncio.shield(
                    self._safe_finalize(
                        user,
                        message_id,
                        entry.content,
                        "stopped",
                        meta,
                        model=model_override,
                    )
                )
                if saved is not None:
                    entry.saved_message = saved
                    _record_idempotency("stopped", saved)
            raise
        except Exception:
            outcome = await _handle_terminal_error(
                "stream_error",
                "Streaming failed unexpectedly.",
                "Response generation was interrupted due to a server error.",
            )
            if outcome is not None:
                yield outcome
        finally:
            await asyncio.shield(_cancel_entry_flush(entry))
            if not entry.finalized:
                final_status = "stopped" if entry.stop_event.is_set() else "completed"
                entry.status = final_status
                entry.finalized = True
                _record_idempotency(final_status)
                meta = _build_assistant_metadata(
                    client_message_id,
                    web_search=entry.web_search_meta,
                    document_citations=entry.document_citations,
                )
                model_override = entry.model if (entry.model and entry.model != initial_model) else None
                saved = await asyncio.shield(
                    self._safe_finalize(
                        user,
                        message_id,
                        entry.content,
                        final_status,
                        meta,
                        model=model_override,
                    )
                )
                if saved is not None:
                    entry.saved_message = saved
                    _record_idempotency(final_status, saved)
            active_streams.unregister(message_id)

    async def _safe_finalize(
        self,
        user: AuthenticatedUser,
        message_id: str,
        content: str,
        status: str,
        metadata: dict[str, Any] | None = None,
        *,
        model: str | None = None,
    ) -> dict[str, Any] | None:
        try:
            updates: dict[str, Any] = {"content": content, "status": status}
            if metadata is not None:
                updates["metadata"] = metadata
            if model is not None:
                updates["model"] = model
            return await self.db.update_message(user, message_id, updates)
        except Exception as exc:
            detail = f"{type(exc).__name__}({exc.code})" if isinstance(exc, AppError) else type(exc).__name__
            logger.error("Failed to finalize message %s to status=%s: %s", message_id, status, detail)
            return None

    async def stop_generation(
        self,
        user: AuthenticatedUser,
        conversation_id: str,
        message_id: str,
    ) -> dict[str, Any]:
        # Verify conversation belongs to user via RLS
        await self.db.get_conversation(user, conversation_id)

        entry = active_streams.get_for_user(user.id, message_id)
        if entry is not None:
            async with entry.finalize_lock:
                if entry.finalized and entry.status in {"completed", "error", "stopped"}:
                    if entry.saved_message is not None:
                        return {
                            "message_id": entry.saved_message["id"],
                            "status": entry.saved_message["status"],
                            "content": entry.saved_message["content"],
                        }
                else:
                    entry.stop_event.set()
                    entry.status = "stopped"
                    entry.finalized = True
                    await _cancel_entry_flush(entry)
                    stop_updates: dict[str, Any] = {"content": entry.content, "status": "stopped"}
                    if entry.model and entry.initial_model and entry.model != entry.initial_model:
                        stop_updates["model"] = entry.model
                    meta = _build_assistant_metadata(
                        entry.client_message_id,
                        web_search=entry.web_search_meta,
                        document_citations=entry.document_citations,
                    )
                    if meta is not None:
                        stop_updates["metadata"] = meta
                    try:
                        saved = await self.db.update_message(
                            user,
                            message_id,
                            stop_updates,
                        )
                    except Exception:
                        entry.finalized = False
                        raise
                    entry.saved_message = saved
                    if entry.client_message_id:
                        active_streams.set_idempotency_result(
                            user.id,
                            entry.client_message_id,
                            status="stopped",
                            conversation=entry.conversation,
                            user_message=entry.user_message,
                            assistant_message=saved,
                        )
                    return {
                        "message_id": saved["id"],
                        "status": saved["status"],
                        "content": saved["content"],
                    }

        # Stream already finished or disconnected; return current DB state without clobbering completed/error rows.
        messages = await self.db.list_messages(user, conversation_id)
        for msg in messages:
            if str(msg["id"]) == message_id:
                if msg["status"] == "streaming":
                    msg = await self.db.update_message(user, message_id, {"status": "stopped"})
                return {
                    "message_id": msg["id"],
                    "status": msg["status"],
                    "content": msg["content"],
                }

        raise AppError(status_code=404, code="not_found", message="Message not found.")
