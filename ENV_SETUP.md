# Z Chatbot — Environment Variables & Configuration Guide

> **Snapshot:** Repository `HEAD` `96a16b7` (2026-12-28)  
> **Zero-Secret Rule:** This guide lists **variable names, defaults, and safe format placeholders only**. Never commit `.env` files or place backend API keys in `VITE_*`, `EXPO_PUBLIC_*`, or Flutter `--dart-define` values.

---

## 1. Zero-Secret Frontend Boundary

All client builds (React web app, Expo mobile app, and Flutter Android app) are strictly public artifacts:

- **Allowed in clients:** Supabase project URL, Supabase public anon/publishable key, FastAPI backend base URL, and OAuth app URL scheme.
- **Strictly backend-only:** `LLM_API_KEY`, `EMBEDDING_API_KEY`, `WEB_SEARCH_API_KEY`, `ELEVENLABS_API_KEY`, `DEEPAI_API_KEY`, `GEMINI_IMAGE_API_KEY`, `SUPABASE_JWT_SECRET`, and `SUPABASE_SERVICE_ROLE_KEY`.
- Backend Pydantic `Settings` (`backend/app/config.py`) wraps all secret keys in `SecretStr`, redacts key patterns in logs/errors, and never serializes them in `/api/config` or error responses.
- `backend/app/main.py` refuses to start if `CORS_ORIGINS` contains `*` while `allow_credentials=True`.

---

## 2. Frontend Variables (Web — `VITE_*`)

Inlined at build time by Vite (`frontend/vite.config.ts` loads from repo root `envDir: '..'`). In GitHub Actions, set these as **Repository Variables** (`vars.*`), not Secrets (they are baked into public JS).

| Variable Name | Source | Default / Placeholder | Purpose |
|---|---|---|---|
| `VITE_SUPABASE_URL` | `.env.example`, `deploy-pages.yml` | `${SUPABASE_URL}` | Public Supabase project URL |
| `VITE_SUPABASE_ANON_KEY` | `.env.example`, `deploy-pages.yml` | `${SUPABASE_ANON_KEY}` | Public Supabase anon / publishable key |
| `VITE_API_BASE_URL` | `.env.example`, `deploy-pages.yml`, `docker-compose.yml` | `http://localhost:8000` | FastAPI backend base URL (no trailing slash) |
| `VITE_BASE_PATH` | `frontend/vite.config.ts`, `frontend/Dockerfile` | `/zbot/` (build/preview), `/` (dev/Docker) | Public URL base path for SPA asset resolution |

---

## 3. Backend Server & CORS

| Variable Name | Source | Default (`config.py` / `.env.example` / `render.yaml`) | Purpose |
|---|---|---|---|
| `APP_ENV` | `.env.example`, `render.yaml` | `development` (`production` on Render) | Runtime mode; skips prewarm task when `test` |
| `BACKEND_HOST` | `.env.example` | `0.0.0.0` | Local server bind host |
| `BACKEND_PORT` | `.env.example`, `docker-compose.yml` | `8000` | Local server bind port (`PORT` used by Render Dockerfile) |
| `CORS_ORIGINS` | `.env.example`, `render.yaml` | `http://localhost:5173,http://localhost:3000` | Explicit comma-separated allowed origins (wildcard `*` rejected) |

---

## 4. Supabase Configuration

| Variable Name | Scope | Source | Notes |
|---|---|---|---|
| `SUPABASE_URL` | Public / Backend | `.env.example`, `render.yaml` | Project base URL (`https://your-project-ref.supabase.co`) |
| `SUPABASE_ANON_KEY` | Public / Backend | `.env.example`, `render.yaml` | Public anon/publishable key; sent alongside caller JWT for RLS |
| `SUPABASE_JWT_SECRET` | **Backend ONLY** | `.env.example`, `render.yaml` | Optional legacy HS256 secret; modern projects verify via JWKS / `/auth/v1/user` |
| `SUPABASE_SERVICE_ROLE_KEY` | **Backend ONLY** | `.env.example`, `render.yaml` | Optional admin-only key; **never** used for normal user requests |

---

## 5. LLM Provider Configuration (Backend Only)

Supports config-only provider switching (`openai`, `openrouter`, `ollama`, `gemini`, `custom`).

| Variable Name | Source | `.env.example` Default | `render.yaml` Value | Purpose |
|---|---|---|---|---|
| `LLM_PROVIDER` | `.env.example`, `render.yaml` | `openai` | `gemini` | Primary provider preset ID |
| `LLM_BASE_URL` | `.env.example` | `https://api.openai.com/v1` | *(preset)* | Base URL override for OpenAI-compatible providers |
| `LLM_API_KEY` | `.env.example`, `render.yaml` | *(placeholder)* | `sync: false` | Secret API key for primary LLM provider |
| `LLM_DEFAULT_MODEL` | `.env.example`, `render.yaml` | `gpt-4o-mini` | `gemini-3.5-flash-lite` | Default chat model |
| `LLM_AVAILABLE_MODELS` | `.env.example`, `render.yaml` | `gpt-4o-mini,gpt-4o,gpt-4.1-mini` | `gemini-3.5-flash-lite,gemini-flash-lite-latest,gemini-3.5-flash` | Comma-separated model list exposed in `/api/config` |
| `LLM_PROVIDERS_JSON` | `config.py` | `""` | — | Optional JSON map for multi-provider setups |
| `LLM_DEFAULT_TEMPERATURE` | `.env.example` | `0.4` | *(default)* | Sampling temperature (`0.0–2.0`) |
| `LLM_DEFAULT_MAX_TOKENS` | `.env.example` | `2048` | *(default)* | Output token limit (`64–32768`) |
| `LLM_TIMEOUT_SECONDS` | `.env.example` | `60` | *(default)* | Overall LLM request timeout (`s`) |
| `LLM_FIRST_TOKEN_TIMEOUT_SECONDS` | `.env.example`, `render.yaml` | `5` | `"5"` | First-token timeout (`s`) before retry/fallback |
| `LLM_GEMINI_THINKING_LEVEL` | `.env.example`, `render.yaml` | `minimal` | `minimal` | Gemini `ThinkingConfig` level (fast TTFT) |
| `LLM_MAX_RETRIES` | `.env.example`, `render.yaml` | `3` | `"3"` | Jittered retry attempts on transient `408`/burst `429`/`5xx` |
| `LLM_RETRY_BASE_DELAY_SECONDS` | `.env.example` | `1.0` | *(default)* | Base backoff delay (`s`) |
| `LLM_CONTEXT_WINDOW_MESSAGES` | `.env.example` | `20` | *(default)* | Recent messages retained per LLM turn (`2–100`) |
| `LLM_DEFAULT_SYSTEM_PROMPT` | `.env.example` | *(multilingual prompt)* | *(default)* | Default system prompt injected on chat turns |

---

## 6. Feature Flags

| Variable Name | `.env.example` | `render.yaml` | Effect |
|---|---|---|---|
| `FEATURE_MEMORY` | `false` | `"false"` | Gates `/api/memories` & chat memory injection (keep `false` until live migration & embedding verified) |
| `FEATURE_DOCUMENTS` | `false` | `"false"` | Gates `/api/documents` & chat RAG injection (keep `false` until live migration & embedding verified) |
| `FEATURE_FEEDBACK` | `false` | `"true"` | Exposes feedback thumbs up/down UI controls |
| `FEATURE_WEB_SEARCH` | `false` | `"true"` | Enables Tavily/search grounding in chat |
| `FEATURE_VOICE` | `false` | `"true"` | Gates `/api/voice/*` STT/TTS endpoints |
| `FEATURE_EXPORT` | `false` | `"true"` | Exposes conversation Markdown export & account data export controls |
| `FEATURE_IMAGE_GENERATION` | `false` | `"true"` | Gates `/api/images/*` *(image features out of scope for this completion cycle)* |

---

## 7. RAG, Embeddings & Long-Term Memory (Backend Only)

> **Important — `gemini-embedding-001` & 1536-dim MRL Normalization:**  
> Gemini embedding models (`gemini-embedding-001` and `gemini-embedding-2`) return **3072** dimensions by default, while Supabase `pgvector` columns (`user_memories.embedding`, `document_chunks.embedding`) are `extensions.vector(1536)`. `EmbeddingService` passes `output_dimensionality=1536` (Matryoshka Representation Learning truncation) and **explicitly L2-normalizes every vector** because truncated MRL vectors are not unit-length (live probe measured raw L2 norm `0.698243`).  
> If a local `.env` still has `EMBEDDING_MODEL=text-embedding-3-small`, update it to `gemini-embedding-001` — Gemini returns HTTP `404` for OpenAI model names.

| Variable Name | Source | Default | Purpose |
|---|---|---|---|
| `EMBEDDING_API_KEY` | `config.py` | `""` | Optional dedicated Gemini embedding key (falls back to Gemini provider key if unset) |
| `EMBEDDING_MODEL` | `.env.example`, `render.yaml` | `gemini-embedding-001` | Embedding model name (`gemini-embedding-001` recommended) |
| `EMBEDDING_DIMENSIONS` | `.env.example`, `render.yaml` | `1536` | Vector output dimensionality (matches `vector(1536)` schema) |
| `EMBEDDING_TIMEOUT_SECONDS` | `config.py` | `30.0` | Timeout per embedding call (`s`) |
| `EMBEDDING_BATCH_SIZE` | `config.py` | `32` | Texts embedded per API batch (`1–100`) |
| `MAX_UPLOAD_SIZE_MB` | `.env.example` | `10` | Maximum RAG document upload size (`1–100` MB) |
| `RAG_CHUNK_SIZE` | `.env.example` | `900` | Target characters per document chunk (`200–4000`) |
| `RAG_CHUNK_OVERLAP` | `.env.example` | `150` | Character overlap between adjacent chunks (`0–1000`) |
| `RAG_TOP_K` | `.env.example` | `5` | Max document chunks injected per chat turn (`1–20`) |
| `RAG_SIMILARITY_THRESHOLD` | `config.py` | `0.55` | Minimum cosine similarity for document matches |
| `MEMORY_TOP_K` | `.env.example` | `5` | Max saved memories injected per chat turn (`1–20`) |
| `MEMORY_SIMILARITY_THRESHOLD` | `config.py` | `0.55` | Minimum cosine similarity for memory matches |
| `DOCUMENT_BUCKET_NAME` | `config.py` | `user-documents` | Private Supabase Storage bucket name |

---

## 8. Web Search (Backend Only)

| Variable Name | Source | `.env.example` | `render.yaml` | Purpose |
|---|---|---|---|---|
| `WEB_SEARCH_PROVIDER` | `.env.example`, `render.yaml` | `""` | `tavily` | Active web search provider (`tavily`) |
| `WEB_SEARCH_API_KEY` | `.env.example`, `render.yaml` | `""` | `sync: false` | Secret Tavily API key |
| `WEB_SEARCH_MAX_RESULTS` | `config.py` | `5` | *(default)* | Max search results returned (`1–10`) |
| `WEB_SEARCH_TIMEOUT_SECONDS` | `config.py` | `6.0` | *(default)* | Tavily request timeout (`s`) |

---

## 9. Voice — ElevenLabs STT / TTS (Backend Only)

| Variable Name | Source | `.env.example` / `render.yaml` Default | Purpose |
|---|---|---|---|
| `ELEVENLABS_API_KEY` | `.env.example`, `render.yaml` | `""` / `sync: false` | Secret ElevenLabs API key |
| `ELEVENLABS_STT_MODEL` | `.env.example`, `render.yaml` | `scribe_v2` | Speech-to-text model |
| `ELEVENLABS_TTS_MODEL` | `.env.example`, `render.yaml` | `eleven_flash_v2_5` | Low-latency streaming TTS model |
| `ELEVENLABS_VOICE_ID` | `.env.example`, `render.yaml` | `Xb7hH8MSUJpSbSDYk0k2` | Default curated premade voice ID (Alice) |
| `ELEVENLABS_VOICE_SPEED_DEFAULT` | `.env.example` | `1.0` | Default TTS speed (`0.7–1.2`) |
| `ELEVENLABS_VOICE_STABILITY` | `.env.example` | `0.55` | Default TTS stability (`0.0–1.0`) |
| `ELEVENLABS_VOICE_SIMILARITY` | `.env.example` | `0.80` | Default TTS similarity boost (`0.0–1.0`) |
| `ELEVENLABS_VOICE_STYLE` | `.env.example` | `0.10` | Default TTS style exaggeration (`0.0–1.0`) |
| `VOICE_CACHE_TTL_SECONDS` | `.env.example` | `900` | In-memory LRU MP3 cache TTL (`s`) |
| `VOICE_CACHE_MAX_ENTRIES` | `.env.example` | `64` | Max cached MP3 responses |
| `VOICE_MAX_AUDIO_MB` | `.env.example` | `10` | Max STT audio upload size (`1–25` MB) |
| `VOICE_TIMEOUT_SECONDS` | `config.py` | `45.0` | Upstream ElevenLabs request timeout (`s`) |

---

## 10. Rate Limits

| Variable Name | Source | Default | Purpose |
|---|---|---|---|
| `RATE_LIMIT_CHAT_PER_MINUTE` | `.env.example` | `20` | Per-user chat/TTS/search limit per 60s (per-IP is `2×`) |
| `RATE_LIMIT_UPLOAD_PER_MINUTE` | `.env.example` | `10` | Per-user document/audio upload limit per 60s (per-IP is `2×`) |

---

## 11. Image Generation Variables (Present in Repo — Out of Scope)

Documented strictly for completeness against `.env.example` and `render.yaml` (`image` features were out of scope for this completion cycle): `IMAGE_PROVIDER`, `DEEPAI_API_KEY`, `GEMINI_IMAGE_API_KEY`, `POLLINATIONS_BASE_URL`, `DEEPAI_BASE_URL`, `IMAGE_MODEL`, `IMAGE_AVAILABLE_MODELS`, `IMAGE_BUCKET_NAME`, `IMAGE_MAX_UPLOAD_MB`, `IMAGE_TIMEOUT_SECONDS`, `IMAGE_SIGNED_URL_EXPIRY_SECONDS`.

---

## 12. Mobile Clients (Zero Secrets)

### Flutter Android (`flutter_app/lib/config/app_config.dart` — `--dart-define`)
Passed exclusively at compile/run time via `--dart-define=KEY=VALUE`:

| `--dart-define` Name | Default | Purpose |
|---|---|---|
| `API_BASE_URL` | `https://zbot-backend.onrender.com` | FastAPI backend URL (`http://10.0.2.2:8000` for Android emulator local dev) |
| `SUPABASE_URL` | `""` | Public Supabase project URL |
| `SUPABASE_ANON_KEY` | `""` | Public Supabase anon/publishable key |

### Expo / React Native (`mobile/.env.example` — `EXPO_PUBLIC_*`)
| Variable Name | Default | Purpose |
|---|---|---|
| `EXPO_PUBLIC_API_BASE_URL` | `http://10.0.2.2:8000` | FastAPI backend URL (no trailing slash) |
| `EXPO_PUBLIC_SUPABASE_URL` | `""` | Public Supabase project URL |
| `EXPO_PUBLIC_SUPABASE_ANON_KEY` | `""` | Public Supabase anon/publishable key |
| `EXPO_PUBLIC_APP_SCHEME` | `zchatbot` | Deep-link URL scheme for OAuth redirects |
