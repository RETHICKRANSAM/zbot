# Z Chatbot — Architecture Design (Stage 1)

## 1. High-Level Architecture

Z Chatbot splits cleanly into two independent services orchestrated via Docker Compose and backed by Supabase (Auth, PostgreSQL + `pgvector`, Storage):

- **`frontend/` (React + TypeScript + Vite + Tailwind CSS)**:
  - Authenticates users directly via `@supabase/supabase-js` using only `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`.
  - Never receives or stores `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_JWT_SECRET`, or any LLM/search API keys.
  - Communicates with `backend/` using the user's Supabase access token (`Authorization: Bearer <jwt>`).
  - Fetches runtime feature flags and public model metadata from `GET /api/config`; any disabled feature module hides its UI controls completely.

- **`backend/` (Python FastAPI + httpx + Pydantic)**:
  - Verifies the Bearer JWT on every protected endpoint (supporting Supabase JWKS asymmetric keys, HS256 JWT secret, and `/auth/v1/user` verification).
  - Executes database reads/writes against Supabase PostgREST using the **authenticated user's JWT**, so PostgreSQL **Row Level Security (RLS)** enforces strict per-user data isolation at the database layer.
  - Manages configurable LLM providers (`openai`, `openrouter`, `ollama`, `gemini`, `custom` OpenAI-compatible APIs), bounded exponential backoff retries on `429`/`5xx`, SSE streaming, explicit stop/interruption persistence, and per-user / per-IP rate limiting.
  - Exposes auto-generated OpenAPI documentation at `/docs`, `/redoc`, and `/openapi.json`.

## 2. Release & Feature Flag Architecture

| Release | Scope | Feature Flags |
| --- | --- | --- |
| **R1 (Core Chat)** | Supabase Auth, streaming multi-turn chat, stop/regenerate, history (new/search/rename/delete), configurable provider/model/temperature/tokens/system prompt, 429 retry/backoff, light/dark themes, responsive layout | Always active |
| **R2 (Intelligence)** | Long-term memory, PDF/text upload & extraction, Document Q&A (RAG), response feedback | `FEATURE_MEMORY`, `FEATURE_DOCUMENTS`, `FEATURE_FEEDBACK` |
| **R3 (Extras)** | Web search with citations, voice input & TTS, Markdown export | `FEATURE_WEB_SEARCH`, `FEATURE_VOICE`, `FEATURE_EXPORT` |

## 3. Data Model & RLS (`supabase/migrations/001_initial_schema.sql`)

All tables include `created_at` and `updated_at` timestamps, foreign keys with `ON DELETE CASCADE`, indexes, and RLS policies scoping access to `auth.uid()`:

- `profiles`: user preferences (`theme`, `display_name`, `settings` jsonb) linked 1:1 to `auth.users`.
- `conversations`: `user_id`, `title`, `updated_at` with index `(user_id, updated_at DESC)`.
- `messages`: `conversation_id`, `user_id`, `role`, `content`, `status` (`streaming | completed | stopped | error`), `model`, `metadata` with index `(conversation_id, created_at ASC)`.
- `user_memories`: `user_id`, `content`, `embedding vector(1536)` with HNSW vector index (for R2).
- `documents`: `user_id`, `name`, `mime_type`, `size_bytes`, `storage_path`, `status`, `page_count` (for R2).
- `document_chunks`: `document_id`, `user_id`, `page`, `chunk_index`, `text`, `embedding vector(1536)` with HNSW vector index (for R2).
- `feedback`: `message_id`, `user_id`, `rating`, `comment` with unique `(message_id, user_id)` (for R2).

## 4. Streaming, Stop & Retry Flows (F2, F3, F6)

1. **Stream (`POST /api/chat/stream`)**:
   - Validates user JWT, checks per-user & per-IP rate limit, verifies conversation ownership via RLS.
   - Saves the new `user` message (unless `regenerate=true`) and creates an `assistant` placeholder message with `status='streaming'`.
   - Loads recent conversation turns (`LLM_CONTEXT_WINDOW_MESSAGES`) and resolves model config from backend defaults + user settings.
   - Streams chunks via SSE (`meta`, `delta`, `retry`, `done`, `error`).
2. **Stop (`POST /api/chat/stop` or client disconnect)**:
   - Signals the active stream cancellation token for `(user_id, message_id)`.
   - Persists the accumulated partial text with `status='stopped'` so reloading the chat preserves the partial answer.
3. **429 / Transient Failure Handling (F6)**:
   - On HTTP `429` or `502/503/504`, retries up to `LLM_MAX_RETRIES` times with `Retry-After` / exponential backoff + jitter.
   - Emits an informational `retry` SSE event while retrying; if all retries fail, updates the message `status='error'` and returns a clean, non-secret error message to the UI.
