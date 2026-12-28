# Z Chatbot — API Documentation

> **Base URL (Local):** `http://localhost:8000`  
> **Base URL (Production):** `https://zbot-backend.onrender.com` (note: verify deployment currency in [DEPLOYMENT_GUIDE.md](DEPLOYMENT_GUIDE.md))  
> **Interactive OpenAPI Docs:** `/docs` (Swagger UI), `/redoc`, `/openapi.json`  
> **Snapshot:** Repository `HEAD` `96a16b7` — every router mounted in `backend/app/main.py`.  
> **Security Notice:** Zero secrets, API keys, tokens, JWTs, or private user data appear in this document.

---

## 1. Cross-Cutting Conventions

### Authentication (3-Tier Supabase JWT Verification)
Protected endpoints require `Authorization: Bearer <supabase_access_token>`. `backend/app/auth/dependencies.py` verifies tokens in order:
1. **HS\* Symmetric Signature** using `SUPABASE_JWT_SECRET` (if configured on legacy projects).
2. **Asymmetric JWKS Verification** (`ES256`, `ES384`, `RS256`, `RS384`, `EdDSA`) using cached `{SUPABASE_URL}/auth/v1/.well-known/jwks.json` (1-hour TTL, deduplicated lock).
3. **Auth API Fallback** calling `GET {SUPABASE_URL}/auth/v1/user` (cached 45s keyed by SHA-256 token hash).

All database queries execute through `SupabaseUserDB` with `apikey: <anon_key>` and the **caller's Bearer JWT** so PostgreSQL RLS policies remain strictly enforced.

### Correlation Header
- Middleware accepts an inbound `X-Request-Id` or `X-Correlation-Id` matching `^[A-Za-z0-9._-]{1,64}$` (otherwise generates a 16-hex ID).
- Every response echoes `X-Request-Id` (exposed via CORS `expose_headers`).

### Unified Error Envelope
All domain, HTTP, validation, and unexpected errors (`backend/app/middleware/errors.py`) return:
```json
{
  "error": {
    "code": "string",
    "message": "Human-readable safe message",
    "details": {}
  }
}
```
- `details` is omitted when empty. Validation errors (`422`) set `code: "validation_error"` with `details.fields: [{ "loc": "...", "msg": "..." }]`.
- Unexpected server errors (`500`) log only method, path, correlation ID, and exception class name — never request bodies, tokens, or stack traces.
- Feature-flagged routers return `403` with `code: "feature_disabled"` when disabled.

### Rate Limits
`SlidingWindowRateLimiter` (`backend/app/middleware/rate_limit.py`) uses an in-memory 60-second sliding window with periodic expired-key pruning. Client IP is extracted from the **rightmost valid `X-Forwarded-For` hop** (falling back to socket peer) to prevent header spoofing. Exceeding a limit returns `429` with `code: "rate_limit_exceeded"`, header `Retry-After`, and `details.retry_after_seconds`.

| Helper / Limiter | Per-User Limit | Per-IP Limit | Applied Endpoints |
|---|---:|---:|---|
| `enforce_chat_rate_limit` | `RATE_LIMIT_CHAT_PER_MINUTE` (default `20`/min) | `2×` user limit (`40`/min) | `/api/chat`, `/api/chat/stream`, `/api/chat/edit`, `/api/documents/search`, `/api/voice/preview`, `/api/voice/synthesize`, `/api/images/generate` |
| `enforce_upload_rate_limit` | `RATE_LIMIT_UPLOAD_PER_MINUTE` (default `10`/min) | `2×` user limit (`20`/min) | `/api/documents` (`POST`), `/api/voice/transcribe`, `/api/images/edit` |
| `feedback` inline check | `60`/min | — | `POST /api/feedback` |
| `account_export` inline check | `10`/min | — | `GET /api/account/export` |
| `account_delete` inline check | `5`/min | — | `DELETE /api/account` |

### Supported 15 Languages (`SUPPORTED_VOICE_LANGUAGES`)
`auto`, `english`, `tamil`, `tanglish`, `hindi`, `telugu`, `malayalam`, `kannada`, `bengali`, `marathi`, `gujarati`, `punjabi`, `odia`, `assamese`, `urdu`.

---

## 2. System & Public Endpoints (`health.router`)

### `GET /api/health`
- **Auth:** Public
- **Response `200` (`HealthResponse`):** `{ "status": "ok", "app": "Z Chatbot API", "version": "1.0.0" }`

### `GET /api/config`
- **Auth:** Public
- **Response `200` (`PublicConfigResponse`):**
  - `app_name`, `default_provider`, `default_model`, `default_temperature`, `default_max_tokens`, `default_system_prompt`
  - `providers`: `[{ "id", "label", "models": string[] }]` (API keys never exposed)
  - `features`: `{ "memory": bool, "documents": bool, "feedback": bool, "web_search": bool, "voice": bool, "export": bool }`
  - `image_generation_enabled`, `default_image_model`, `image_models`, `image_aspect_ratios`
  - `default_voice_id`, `default_voice_language` (`"auto"`), `default_voice_speed`, `voice_languages` (all 15 values), `voice_options` (`VoiceOption[]`)

---

## 3. Auth (`auth.router`)

### `GET /api/auth/me`
- **Auth:** Required (Bearer JWT)
- **Response `200` (`AuthUserResponse`):** `{ "id": "uuid", "email": "string | null" }`

---

## 4. User Settings (`settings.router`)

### `GET /api/settings`
- **Auth:** Required
- **Response `200` (`SettingsResponse`):** User profile merged with backend defaults:
  - Identity: `id`, `email`, `display_name`, `avatar_url`, `theme` (`"system" | "light" | "dark"`)
  - LLM: `provider`, `model`, `temperature` (`0–2`), `max_tokens` (`64–32768`), `system_prompt`
  - Toggles & Language: `web_search_enabled` (default `true`), `memory_enabled` (default `true`), `auto_speak` (default `false`), `preferred_language` (15 languages, default `"auto"`)
  - Voice: `voice_enabled`, `voice_id`, `voice_language` (15 languages), `voice_speed` (`0.7–1.2`), `voice_stability` (`0–1`), `voice_style` (`0–1`), `voice_similarity_boost` (`0–1`), `voice_auto_detect`
  - `features`: `FeatureFlags`

### `PATCH /api/settings`
- **Auth:** Required
- **Request (`UpdateSettingsRequest`):** Any subset of `display_name` (max 100), `avatar_url` (`http://` or `https://`, max 1024), `theme`, `provider`, `model`, `temperature` (`0–2`), `max_tokens` (`64–32768`), `system_prompt` (max 4000), `web_search_enabled`, `memory_enabled`, `auto_speak`, `preferred_language`, `voice_enabled`, `voice_id`, `voice_language`, `voice_speed` (`0.7–1.2`), `voice_stability` (`0–1`), `voice_style` (`0–1`), `voice_similarity_boost` (`0–1`), `voice_auto_detect`.
- **Notes:** Validates `provider` (`400 invalid_provider`) and `model` (`400 invalid_model`). Switching `provider` resets `model` to the new provider's first configured model if needed. Persists model/voice/preference keys in `profiles.settings` JSONB.
- **Response `200`:** `SettingsResponse`.

---

## 5. Conversations (`conversations.router`)

All endpoints require Bearer JWT and enforce RLS ownership.

| Method & Path | Query / Body | Response | Notes |
|---|---|---|---|
| `GET /api/conversations` | `?q=` (max 120), `?limit=` (`1–100`, default `50`), `?offset=` (`>=0`, default `0`) | `200` `ConversationResponse[]` | Title search, ordered by `updated_at DESC` |
| `POST /api/conversations` | `{ "title": "New Chat" }` (`1–120` chars) | `201` `ConversationResponse` | Creates empty conversation |
| `GET /api/conversations/{conversation_id}` | Path UUID | `200` `ConversationDetailResponse` (`{ conversation, messages }`) | Messages ordered `created_at ASC`; refreshes signed URLs for any image attachments |
| `PATCH /api/conversations/{conversation_id}` | `{ "title": "..." }` (`1–120` chars) | `200` `ConversationResponse` | Renames conversation |
| `DELETE /api/conversations/{conversation_id}` | Path UUID | `204` Empty | Cascades deletion to `messages` and `feedback` |

---

## 6. Chat & Streaming (`chat.router`)

All endpoints require Bearer JWT. `/api/chat`, `/api/chat/stream`, and `/api/chat/edit` enforce `enforce_chat_rate_limit`.

### Shared Request Fields (`ChatStreamRequest`)
- `conversation_id`: UUID | null (creates a new conversation if null)
- `content`: string | null (max 32,000)
- `regenerate`: bool (default `false`)
- `target_message_id`: UUID | null
- `web_search`: bool | null (overrides profile preference)
- `model_overrides`: `UserModelSettings | null` (`provider`, `model`, `temperature`, `max_tokens`, `system_prompt`, `memory_enabled`, `auto_speak`, `preferred_language`, `voice_stability`, `voice_style`, `voice_similarity_boost`)
- `voice_mode`: bool (default `false`)
- `voice_language`: `VoiceLanguagePreference | null`
- `stt_language_code`: string | null (max 16)
- `stt_language_probability`: float | null (`0–1`)
- `client_message_id`: string | null (max 128; enables 900s idempotent replay)

### Endpoints
| Method & Path | Request | Response |
|---|---|---|
| `POST /api/chat` | `ChatStreamRequest` | `200` JSON `ChatCompletionResponse` (`{ conversation, user_message, assistant_message }`) |
| `POST /api/chat/stream` | `ChatStreamRequest` | `200` `text/event-stream` (`Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no`) |
| `POST /api/chat/edit` | `ChatEditRequest` (`conversation_id` UUID, `message_id` UUID, `content` required `1–32000`, plus optional fields above) | `200` `text/event-stream` — updates user message in-place, deletes subsequent turns, streams regenerated assistant reply |
| `POST /api/chat/stop` | `ChatStopRequest` (`conversation_id` UUID, `message_id` UUID) | `200` `ChatStopResponse` (`{ message_id, status, content }`) — cancels active stream and persists partial text with `status: "stopped"` |

### SSE Event Types (`chat_service.py`)
Every frame follows standard SSE syntax (`event: <name>\ndata: <json>\n\n`). During slow upstream calls, the server emits an SSE comment heartbeat `: keep-alive\n\n` every **8 seconds**.

| Event Name | JSON Payload | When Emitted |
|---|---|---|
| `meta` | `{ "conversation", "user_message", "assistant_message" }` | First event on every stream (including idempotent replays) |
| `document_citations` | `{ "message_id", "citations": [{ "document_id", "document_name", "page", "label", "similarity" }] }` | Immediately after `meta` when RAG document chunks matched (persisted in `metadata.document_citations`) |
| `search_status` | `{ "message_id", "status", "message", "queries", "sources" }` | Statuses: `searching`, `grounded`, `unavailable`, `quota_exhausted` |
| `image_status` | `{ "message_id", "status", "message", "image"? }` | Image generation intent turns (out of scope for this completion cycle) |
| `retry` | `{ "attempt", "max_attempts", "retry_after", "reason", "model"? }` | When transient `408`/burst `429`/`5xx`/network errors trigger retry or fallback model |
| `delta` | `{ "message_id", "text" }` | Incremental assistant text chunk |
| `done` | `{ "message": MessageResponse, "status": "completed" \| "stopped" }` | Terminal success or stop event with finalized persisted DB row |
| `error` | `{ "code", "message", "message_id", "partial_content" }` | Terminal failure during streaming (`AppError` or `stream_error`) |

---

## 7. Long-Term Memory (`memories.router`)

- **Auth:** Required
- **Feature Flag:** `FEATURE_MEMORY=true` (otherwise `403 feature_disabled`)

| Method & Path | Query / Body | Response | Notes |
|---|---|---|---|
| `GET /api/memories` | `?category=` (max 40), `?limit=` (`1–200`, default `100`), `?offset=` (`>=0`) | `200` `MemoryResponse[]` | `{ id, user_id, content, category, created_at, updated_at }` |
| `POST /api/memories` | `{ "content": "1–2000", "category": "general" }` | `201` `MemoryResponse` | Generates L2-normalized 1536-dim Gemini embedding |
| `PATCH /api/memories/{memory_id}` | `{ "content"?, "category"? }` | `200` `MemoryResponse` | Verifies RLS ownership **before** re-embedding changed `content` |
| `DELETE /api/memories/{memory_id}` | Path UUID | `204` Empty | Deletes user-owned memory |

---

## 8. Documents & RAG (`documents.router`)

- **Auth:** Required
- **Feature Flag:** `FEATURE_DOCUMENTS=true` (otherwise `403 feature_disabled`)
- **Supported Upload Types:** `.pdf` (magic byte `%PDF-`, max 500 pages via `pypdf`), `.txt`, `.md`, `.csv` (UTF-8, rejects NUL bytes). Max size: `MAX_UPLOAD_SIZE_MB` (default `10 MB`).

| Method & Path | Input / Rate Limit | Response | Notes |
|---|---|---|---|
| `GET /api/documents` | `?limit=` (`1–100`, default `50`), `?offset=` (`>=0`) | `200` `DocumentResponse[]` | `{ id, user_id, name, mime_type, size_bytes, storage_path, status, error_message, page_count, created_at, updated_at }` |
| `POST /api/documents` | `multipart/form-data` field `file` • Upload rate limit | `201` `DocumentResponse` | Validates, extracts, chunks (`900`/`150`), embeds (`1536`-dim L2 norm), stores in private `user-documents` bucket; `413 document_too_large` if oversized |
| `POST /api/documents/search` | `{ "query": "1–2000", "document_id"?: UUID, "top_k"?: 1–20, "similarity_threshold"?: 0–1 }` • Chat rate limit | `200` `DocumentSearchResponse` | `{ matches: DocumentChunkMatch[], citations: DocumentCitation[] }` via `match_document_chunks` RPC |
| `GET /api/documents/{doc_id}` | Path UUID | `200` `DocumentResponse` | Metadata and indexing status (`pending`, `processing`, `ready`, `error`) |
| `DELETE /api/documents/{doc_id}` | Path UUID | `204` Empty | Deletes row, cascaded `document_chunks`, and private storage object |

---

## 9. Feedback (`feedback.router`)

- **Auth:** Required
- **Rate Limit:** `60`/min per user on `POST /api/feedback`.

| Method & Path | Query / Body | Response | Notes |
|---|---|---|---|
| `POST /api/feedback` | `{ "message_id": UUID, "rating": 1 \| -1 \| "up" \| "down", "comment"?: string (max 1000) }` | `200` `FeedbackResponse` | Verifies message ownership via caller JWT (`404` if not owned), upserts on `(message_id, user_id)` |
| `GET /api/feedback` | `?message_id=` (UUID), `?limit=` (`1–200`, default `50`), `?offset=` (`>=0`) | `200` `FeedbackResponse[]` | Ordered `created_at DESC` |

---

## 10. Account Export & Deletion (`account.router`)

- **Auth:** Required
- **Security Headers:** `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`.

### `GET /api/account/export`
- **Query:** `?format=json|markdown` (default `json`)
- **Rate Limit:** `10`/min per user
- **Response `200`:** File attachment (`z-chatbot-export.json` or `z-chatbot-export.md`) containing the caller's `profile`, `conversations`, `messages`, `memories`, and `feedback` (paginated up to `500 × 20` rows per table).

### `DELETE /api/account`
- **Rate Limit:** `5`/min per user
- **Behavior:** Deletes user-owned application rows in FK-safe order (`feedback`, `document_chunks`, `documents`, `user_memories`, `generated_images`, `messages`, `conversations`, `profiles`) strictly under the caller's JWT (RLS).
- **Response `200` (`AccountDeleteResponse`):**
  ```json
  {
    "status": "data_deleted",
    "user_id": "uuid",
    "deleted_counts": { "feedback": 0, "document_chunks": 0, "documents": 0, "user_memories": 0, "generated_images": 0, "messages": 0, "conversations": 0, "profiles": 1 },
    "auth_user_deleted": false,
    "message": "...Permanent removal of the auth.users authentication record requires the Supabase Admin API/Dashboard or user self-service."
  }
  ```

---

## 11. Voice — STT & TTS (`voice.router`)

- **Auth:** Required
- **Feature Flag:** `FEATURE_VOICE=true` (otherwise `403 feature_disabled`)
- **Response Headers (audio streams):** `audio/mpeg`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`.

| Method & Path | Input / Rate Limit | Response | Notes |
|---|---|---|---|
| `GET /api/voice/voices` | None | `200` `VoiceCatalogResponse` | `{ default_voice_id, voices: VoiceOption[12 curated premade], languages: [15], source: "curated" }` |
| `POST /api/voice/preview` | `{ "voice_id"?, "model_id"?, "voice_language": "auto", "speed"?: 0.7–1.2 }` • Chat rate limit | `200` `audio/mpeg` stream | Short localized sample phrase (LRU cached) |
| `POST /api/voice/transcribe` | `multipart/form-data`: `file` (webm/wav/mp3/ogg/mp4/flac, `<= VOICE_MAX_AUDIO_MB`), optional `language_code`, `model_id`, `auto_detect`, `voice_language` • Upload rate limit | `200` `VoiceTranscribeResponse` | `{ text, language_code, language_probability, audio_duration_secs, model_id, detected_style, detected_languages, speech_detected }` |
| `POST /api/voice/synthesize` | `{ "text": "1–10000", "voice_id"?, "model_id"?, "language_code"?, "voice_language"?, "speed"?: 0.7–1.2, "stability"?: 0–1, "similarity_boost"?: 0–1, "style"?: 0–1 }` • Chat rate limit | `200` `audio/mpeg` stream | Streams ElevenLabs TTS (`eleven_flash_v2_5` default) with LRU MP3 cache |

---

## 12. Image Endpoints (`images.router` — Out of Scope)

The following routes remain mounted in `backend/app/main.py` behind `FEATURE_IMAGE_GENERATION` but were **out of scope for this completion cycle**: `POST /api/images/generate`, `POST /api/images/edit`, `GET /api/images/history`, `GET /api/images/{image_id}`, `GET /api/images/{image_id}/download`.
