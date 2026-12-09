from __future__ import annotations

import asyncio
import json
import re
from collections.abc import AsyncGenerator
from dataclasses import dataclass, field
from typing import Any

from app.auth.dependencies import AuthenticatedUser
from app.config import ResolvedProvider, Settings
from app.db.supabase_client import SupabaseUserDB
from app.middleware.errors import AppError
from app.schemas.models import ChatStreamRequest, UserModelSettings
from app.services.image_service import GeminiImageService, is_image_generation_request
from app.services.image_storage_service import ImageStorageService
from app.services.llm_service import (
    SEARCH_FALLBACK_SYSTEM_ADDENDUM,
    TOPIC_SHIFT_SYSTEM_ADDENDUM,
    LLMService,
    is_contextual_followup,
    should_use_google_search,
)
from app.services.multilingual_service import analyze_multilingual_turn
from app.services.web_search_service import TavilySearchService, build_contextual_search_query


def _sse_event(event_name: str, payload: dict[str, Any]) -> str:
    return f"event: {event_name}\ndata: {json.dumps(payload, default=str)}\n\n"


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
class ActiveStreamEntry:
    user_id: str
    conversation_id: str
    stop_event: asyncio.Event = field(default_factory=asyncio.Event)
    content: str = ""
    status: str = "streaming"
    finalized: bool = False
    web_search_meta: dict[str, Any] | None = None


class ActiveStreamRegistry:
    """Tracks active streaming assistant messages so Stop interrupts generation cleanly."""

    def __init__(self) -> None:
        self._entries: dict[str, ActiveStreamEntry] = {}

    def register(self, message_id: str, user_id: str, conversation_id: str) -> ActiveStreamEntry:
        entry = ActiveStreamEntry(user_id=user_id, conversation_id=conversation_id)
        self._entries[message_id] = entry
        return entry

    def get(self, message_id: str) -> ActiveStreamEntry | None:
        return self._entries.get(message_id)

    def request_stop(self, user_id: str, message_id: str) -> ActiveStreamEntry | None:
        entry = self._entries.get(message_id)
        if entry and entry.user_id == user_id:
            entry.stop_event.set()
            return entry
        return None

    def unregister(self, message_id: str) -> None:
        self._entries.pop(message_id, None)


active_streams = ActiveStreamRegistry()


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
    ) -> None:
        self.settings = settings
        self.db = db
        self.llm = llm
        self.web_search_service = web_search_service
        self.image_service = image_service
        self.image_storage = image_storage

    async def prepare_turn(
        self,
        user: AuthenticatedUser,
        req: ChatStreamRequest,
    ) -> dict[str, Any]:
        """Validate request, resolve conversation/history, persist user/placeholder messages."""
        if not req.regenerate and (not req.content or not req.content.strip()):
            raise AppError(status_code=422, code="empty_message", message="Message content cannot be empty.")

        profile = await self.db.get_or_create_profile(user)
        provider, model, temperature, max_tokens, system_prompt = resolve_effective_model_config(
            settings=self.settings,
            profile=profile,
            overrides=req.model_overrides,
        )

        # Create or fetch conversation
        if req.conversation_id is None:
            if req.regenerate:
                raise AppError(
                    status_code=400,
                    code="invalid_regenerate",
                    message="Cannot regenerate without an existing conversation.",
                )
            initial_title = derive_conversation_title(req.content or "New Chat")
            conversation = await self.db.create_conversation(user, title=initial_title)
        else:
            conversation = await self.db.get_conversation(user, str(req.conversation_id))

        conversation_id = str(conversation["id"])
        existing_messages = await self.db.list_messages(user, conversation_id, limit=200)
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

            # Ensure a user turn exists to reply to
            if not any(m["role"] == "user" for m in existing_messages):
                raise AppError(
                    status_code=400,
                    code="nothing_to_regenerate",
                    message="No user prompt found to regenerate from.",
                )
        else:
            # Update generic "New Chat" title on first message
            if conversation.get("title") == "New Chat" and not existing_messages:
                new_title = derive_conversation_title(req.content or "New Chat")
                if new_title != "New Chat":
                    conversation = await self.db.update_conversation(
                        user, conversation_id, {"title": new_title}
                    )

            user_message = await self.db.create_message(
                user,
                conversation_id=conversation_id,
                role="user",
                content=req.content or "",
                status="completed",
            )
            existing_messages.append(user_message)

        # Build bounded short-term context (F2 multi-turn continuity)
        window = self.settings.llm_context_window_messages
        usable_history = [
            m
            for m in existing_messages
            if m["role"] in {"user", "assistant"} and m.get("content") and m.get("status") != "error"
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
            # Drop unrelated web-search-grounded Q&A turns from immediate LLM context so
            # new standalone requests (e.g., coding prompts) do not inherit prior search topics.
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

        lang_profile = analyze_multilingual_turn(latest_user_prompt, filtered_history)
        is_custom_system_override = system_prompt != self.settings.llm_default_system_prompt
        if (
            provider.id == "gemini"
            or not is_custom_system_override
            or lang_profile.style_label != "english"
            or lang_profile.switched_language
            or bool(lang_profile.preferred_response_language)
        ):
            effective_system_prompt = f"{effective_system_prompt}{lang_profile.to_system_guidance()}"

        llm_messages: list[dict[str, str]] = [{"role": "system", "content": effective_system_prompt}]
        for m in filtered_history:
            llm_messages.append({"role": m["role"], "content": m["content"]})

        is_image_intent = bool(
            self.settings.feature_image_generation
            and self.image_service is not None
            and self.image_storage is not None
            and is_image_generation_request(latest_user_prompt)
        )

        placeholder_model = self.settings.image_model if is_image_intent else model
        assistant_placeholder = await self.db.create_message(
            user,
            conversation_id=conversation_id,
            role="assistant",
            content="",
            status="streaming",
            model=placeholder_model,
        )

        profile_settings = profile.get("settings") if isinstance(profile.get("settings"), dict) else {}
        web_search_pref = profile_settings.get("web_search_enabled")
        user_wants_search = True if web_search_pref is None else bool(web_search_pref)
        if req.web_search is not None:
            user_wants_search = req.web_search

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
        }

    async def stream_events(
        self,
        user: AuthenticatedUser,
        prepared: dict[str, Any],
    ) -> AsyncGenerator[str, None]:
        conversation = prepared["conversation"]
        user_message = prepared["user_message"]
        assistant_message = prepared["assistant_message"]
        message_id = str(assistant_message["id"])
        conversation_id = str(conversation["id"])

        entry = active_streams.register(message_id, user.id, conversation_id)

        yield _sse_event(
            "meta",
            {
                "conversation": conversation,
                "user_message": user_message,
                "assistant_message": assistant_message,
            },
        )

        last_flush_len = 0
        llm_messages = [dict(m) for m in prepared["llm_messages"]]
        enable_web_search = bool(prepared.get("enable_web_search", False))
        use_tavily = bool(prepared.get("use_tavily", False))
        prior_used_search = bool(prepared.get("prior_used_search", False))
        latest_user_prompt = str(prepared.get("latest_user_prompt") or "")
        tavily_meta: dict[str, Any] | None = None

        try:
            if prepared.get("is_image_generation") and self.image_service is not None and self.image_storage is not None:
                yield _sse_event(
                    "image_status",
                    {
                        "message_id": message_id,
                        "status": "generating",
                        "message": "Generating image...",
                    },
                )
                generated = await self.image_service.generate_image(
                    prompt=latest_user_prompt,
                    aspect_ratio="1:1",
                )
                if entry.stop_event.is_set():
                    entry.status = "stopped"
                    entry.finalized = True
                    saved = await self.db.update_message(
                        user,
                        message_id,
                        {"content": "", "status": "stopped", "model": generated.model},
                    )
                    yield _sse_event("done", {"message": saved, "status": "stopped"})
                    return

                row = await self.image_storage.save_image(
                    user,
                    data=generated.data,
                    mime_type=generated.mime_type,
                    prompt=latest_user_prompt,
                    model=generated.model,
                    image_type="generated",
                    aspect_ratio="1:1",
                    conversation_id=conversation_id,
                )
                hydrated = await self.image_storage.hydrate_response(
                    user,
                    row,
                    caption=generated.caption,
                )
                stored_image_meta = hydrated.model_dump(
                    mode="json",
                    exclude={"conversation", "user_message", "assistant_message"},
                )
                assistant_content = (generated.caption or "").strip()
                entry.content = assistant_content
                entry.status = "completed"
                entry.finalized = True
                saved = await self.db.update_message(
                    user,
                    message_id,
                    {
                        "content": assistant_content,
                        "status": "completed",
                        "model": generated.model,
                        "metadata": {"generated_image": stored_image_meta},
                    },
                )
                yield _sse_event(
                    "image_status",
                    {
                        "message_id": message_id,
                        "status": "completed",
                        "message": "Image generated.",
                        "image": stored_image_meta,
                    },
                )
                yield _sse_event(
                    "done",
                    {
                        "message": saved,
                        "status": "completed",
                    },
                )
                return

            if use_tavily:
                if should_use_google_search(latest_user_prompt, prior_used_search=prior_used_search):
                    yield _sse_event(
                        "search_status",
                        {
                            "message_id": message_id,
                            "status": "searching",
                            "message": "Searching the web...",
                            "queries": [],
                            "sources": [],
                        },
                    )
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
                        yield _sse_event(
                            "search_status",
                            {
                                "message_id": message_id,
                                "status": "unavailable",
                                "message": err_msg,
                                "queries": [],
                                "sources": [],
                            },
                        )
                    else:
                        history_for_query = [m for m in llm_messages if m.get("role") in {"user", "assistant"}]
                        search_query = build_contextual_search_query(latest_user_prompt, history_for_query)
                        search_result = await self.web_search_service.search(search_query)
                        if search_result.ok:
                            tavily_meta = {
                                "status": "grounded",
                                "queries": list(search_result.queries),
                                "sources": list(search_result.sources),
                            }
                            entry.web_search_meta = tavily_meta
                            llm_messages[0]["content"] = llm_messages[0]["content"] + search_result.snippets_context
                            yield _sse_event(
                                "search_status",
                                {
                                    "message_id": message_id,
                                    "status": "grounded",
                                    "message": "Web search completed.",
                                    "queries": list(search_result.queries),
                                    "sources": list(search_result.sources),
                                },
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
                            yield _sse_event(
                                "search_status",
                                {
                                    "message_id": message_id,
                                    "status": search_result.status,
                                    "message": err_msg,
                                    "queries": list(search_result.queries),
                                    "sources": [],
                                },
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

            async for event in self.llm.stream_completion(
                provider=prepared["provider"],
                model=prepared["model"],
                messages=llm_messages,
                temperature=prepared["temperature"],
                max_tokens=prepared["max_tokens"],
                stop_event=entry.stop_event,
                enable_web_search=enable_web_search,
                prior_used_search=prior_used_search,
            ):
                if event.type == "retry":
                    yield _sse_event(
                        "retry",
                        {
                            "attempt": event.attempt,
                            "max_attempts": event.max_attempts,
                            "retry_after": event.retry_after,
                            "reason": event.reason,
                        },
                    )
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
                    yield _sse_event(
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
                    if entry.stop_event.is_set():
                        continue
                    entry.content += event.text
                    yield _sse_event("delta", {"message_id": message_id, "text": event.text})

                    # Periodically flush partial text in case of sudden server interruption
                    if len(entry.content) - last_flush_len >= 250:
                        await self.db.update_message(user, message_id, {"content": entry.content})
                        last_flush_len = len(entry.content)

                elif event.type == "done":
                    final_status = "stopped" if (entry.stop_event.is_set() or event.finish_reason == "stopped") else "completed"
                    entry.status = final_status
                    entry.finalized = True
                    updates: dict[str, Any] = {"content": entry.content, "status": final_status}

                    if tavily_meta is not None:
                        entry.web_search_meta = tavily_meta
                        updates["metadata"] = {"web_search": tavily_meta}
                    elif event.search_status in {"grounded", "unavailable", "quota_exhausted", "direct"}:
                        ws_payload: dict[str, Any] = {
                            "status": event.search_status,
                            "queries": list(event.search_queries),
                            "sources": list(event.sources),
                        }
                        if event.search_error:
                            ws_payload["error"] = event.search_error
                        entry.web_search_meta = ws_payload
                        updates["metadata"] = {"web_search": ws_payload}
                    elif entry.web_search_meta is not None:
                        updates["metadata"] = {"web_search": entry.web_search_meta}

                    saved = await self.db.update_message(user, message_id, updates)
                    yield _sse_event(
                        "done",
                        {
                            "message": saved,
                            "status": final_status,
                        },
                    )
                    return

        except AppError as exc:
            entry.status = "error"
            entry.finalized = True
            err_meta: dict[str, Any] = {"error_code": exc.code, "error_message": exc.message}
            if entry.web_search_meta is not None:
                err_meta["web_search"] = entry.web_search_meta
            await asyncio.shield(
                self._safe_finalize(
                    user,
                    message_id,
                    entry.content,
                    "error",
                    err_meta,
                )
            )
            yield _sse_event(
                "error",
                {
                    "code": exc.code,
                    "message": exc.message,
                    "message_id": message_id,
                    "partial_content": entry.content,
                },
            )
        except asyncio.CancelledError:
            entry.status = "stopped"
            entry.finalized = True
            meta = {"web_search": entry.web_search_meta} if entry.web_search_meta is not None else None
            await asyncio.shield(self._safe_finalize(user, message_id, entry.content, "stopped", meta))
            raise
        except Exception:
            entry.status = "error"
            entry.finalized = True
            err_meta: dict[str, Any] = {
                "error_code": "stream_error",
                "error_message": "Streaming failed unexpectedly.",
            }
            if entry.web_search_meta is not None:
                err_meta["web_search"] = entry.web_search_meta
            await asyncio.shield(
                self._safe_finalize(
                    user,
                    message_id,
                    entry.content,
                    "error",
                    err_meta,
                )
            )
            yield _sse_event(
                "error",
                {
                    "code": "stream_error",
                    "message": "Response generation was interrupted due to a server error.",
                    "message_id": message_id,
                    "partial_content": entry.content,
                },
            )
        finally:
            if not entry.finalized:
                final_status = "stopped" if entry.stop_event.is_set() else "completed"
                entry.finalized = True
                meta = {"web_search": entry.web_search_meta} if entry.web_search_meta is not None else None
                await asyncio.shield(self._safe_finalize(user, message_id, entry.content, final_status, meta))
            active_streams.unregister(message_id)

    async def _safe_finalize(
        self,
        user: AuthenticatedUser,
        message_id: str,
        content: str,
        status: str,
        metadata: dict[str, Any] | None = None,
    ) -> None:
        try:
            updates: dict[str, Any] = {"content": content, "status": status}
            if metadata is not None:
                updates["metadata"] = metadata
            await self.db.update_message(user, message_id, updates)
        except Exception:
            pass

    async def stop_generation(
        self,
        user: AuthenticatedUser,
        conversation_id: str,
        message_id: str,
    ) -> dict[str, Any]:
        # Verify conversation belongs to user via RLS
        await self.db.get_conversation(user, conversation_id)

        entry = active_streams.request_stop(user.id, message_id)
        if entry is not None:
            stop_updates: dict[str, Any] = {"content": entry.content, "status": "stopped"}
            if entry.web_search_meta is not None:
                stop_updates["metadata"] = {"web_search": entry.web_search_meta}
            saved = await self.db.update_message(
                user,
                message_id,
                stop_updates,
            )
            entry.status = "stopped"
            entry.finalized = True
            return {
                "message_id": saved["id"],
                "status": saved["status"],
                "content": saved["content"],
            }

        # Stream already finished or disconnected; return current DB state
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
