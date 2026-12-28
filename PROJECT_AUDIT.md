# Z Chatbot — Project Audit (Phase 1 Baseline)

**Audit Date:** 2026-12-28  
**Repository HEAD / `origin/main`:** `23e7600e6f41d965de1204aa3e253446a09b3920` (`23e7600`, clean working tree)  
**Scope:** Read-only code, architecture, security, deployment, and live-integration audit (no secrets, keys, tokens, emails, or private user data included).  
**Excluded:** Image generation/editing features (outside Phases 2–14 chat/voice/RAG/mobile audit scope).

---

## 1. Executive Summary

Z Chatbot has a solid, tested core web chat application (React 19 + Vite + TypeScript frontend, FastAPI + `google-genai` backend, Supabase Postgres 17 with RLS on all 8 tables, and GitHub Pages hosting). All baseline automated checks pass.

However, **four critical findings** shape the upcoming implementation phases:

1. **Live Render deployment is stale (pre-`1bb0038`):** Although `origin/main` is at `23e7600`, `https://zbot-backend.onrender.com` serves an older build (consistent with `f39eceb` vintage). `POST /api/chat`, `GET /api/voice/voices`, and `POST /api/voice/preview` return **`404`** live, `X-Request-Id` is absent and rejected on CORS preflight (`400`), `gemini-flash-lite-latest` is missing from `/api/config`, and voice catalog/preview fields are missing. Note that `GEMINI_ERROR_DIAGNOSIS.md:102` inaccurately states fixes are not yet pushed to `origin/main`—they are pushed, just not deployed to Render.
2. **RAG and Long-Term Memory are schema-only:** `supabase/migrations/001_initial_schema.sql` provisions `pgvector` tables (`user_memories`, `documents`, `document_chunks`), bucket `user-documents`, and RPCs (`match_user_memories`, `match_document_chunks`), and config flags exist (`feature_memory=false`, `feature_documents=false`), but there are zero backend routes/services, zero document parsing/chunking dependencies, and zero frontend wiring. In addition, Gemini embedding models default to **3072** dimensions while the pgvector columns are **`vector(1536)`** (explicit `output_dimensionality=1536` MRL works on both `gemini-embedding-001` and `gemini-embedding-2`).
3. **ElevenLabs API key is scoped (read endpoints blocked):** Read-only probes to `/v1/user/subscription`, `/v1/models`, and `/v1/voices` returned HTTP `401` (`missing_permissions`: `user_read`, `models_read`, `voices_read`), blocking quota/model/voice catalog inspection. STT/TTS execution endpoints were not probed to avoid consuming credits.
4. **Supabase security/migration drift & mobile stack mismatch:** Migration `004_generated_images` was applied manually outside Supabase's recorded migration history, and 3 `WARN` security advisors are active (`rls_auto_enable()` executable by `anon` & `authenticated`, plus leaked password protection disabled). The existing `mobile/` directory is a React Native / Expo scaffold—not Flutter.

### Locked User Decisions for Implementation

- **Theme System:** Obsidian Monochrome Glass (dark mode) + Pearl-White (light mode).
- **Web Search Toggle:** Lives in **Settings only** (keep removed from Composer toolbar).
- **Mobile Client:** Build a **Flutter Android client** after web and backend stability are complete.

### Baseline Test & Build Results (Local `HEAD` `23e7600`)

| Check | Command | Result | Duration / Notes |
|---|---|---|---|
| Backend tests | `pytest` | **PASS — 120/120 passed** | `30.21s` (`exit 0`) |
| Frontend typecheck | `npx tsc --noEmit` | **PASS — 0 errors** | `exit 0` (`strict`, `noUnusedLocals`, `noUnusedParameters`) |
| Frontend unit tests | `npx vitest run` | **PASS — 65/65 passed** (7 files) | `33.24s` (`exit 0`) |
| Frontend production build | `npm run build` (`tsc -b && vite build`) | **PASS** | `10.96s` (`exit 0`) |

**Local Vite Build Artifact Sizes (`frontend/dist/`):**

| Artifact | Size | Gzip |
|---|---:|---:|
| `dist/index.html` | `1.98 kB` | `0.79 kB` |
| `dist/assets/index-BJ6Q1gJP.css` | `86.50 kB` | `15.02 kB` |
| `dist/assets/vendor-react-DibfYD7n.js` | `4.22 kB` | `1.58 kB` |
| `dist/assets/ImageStudio-BbdXiK9b.js` | `25.74 kB` | `5.88 kB` |
| `dist/assets/SettingsModal-Dmhtf60P.js` | `27.67 kB` | `6.60 kB` |
| `dist/assets/vendor-icons-Bf6XyPWO.js` | `30.20 kB` | `7.91 kB` |
| `dist/assets/vendor-supabase-ptLrTJHV.js` | `232.04 kB` | `60.58 kB` |
| `dist/assets/vendor-markdown-mrqpgmN9.js` | `352.46 kB` | `107.46 kB` |
| `dist/assets/index-BkEbzZ8N.js` | `370.75 kB` | `103.88 kB` |

*(Note: Live GitHub Pages serves `index-BtojGyiu.js` at `370,752` bytes with identical CSS and vendor chunk hashes.)*

---

## 2. Integration Status Table

Status taxonomy:
- **Configured** — Present in repo config / `.env` only, not exercised.
- **Connected** — Reachable over network, but degraded, drifted, or unauthenticated.
- **Live verified** — Exercised end-to-end against the real service and confirmed working.
- **Failed** — Live check failed / contract broken.
- **Blocked** — Cannot verify without elevated permissions, credentials, or user interactive sign-in.

| Integration / Capability | Scope | Status | Evidence & Notes |
|---|---|---|---|
| **Google Gemini — Chat (`generate_content`)** | Local direct (`google-genai` 3.7.0) | **Live verified** | HTTP `200`, `968.8ms`, model `gemini-3.5-flash-lite`, `ThinkingLevel.MINIMAL`, reply `"OK"` (`prompt_tokens=6`, `output_tokens=1`, `thoughts_tokens=null`). All 3 configured chat models (`gemini-3.5-flash-lite`, `gemini-flash-lite-latest`, `gemini-3.5-flash`) listed among 75 models (`305.5ms`). |
| **Google Gemini — Streaming (`generate_content_stream`)** | Local direct | **Live verified** | HTTP `200`, **TTFT `937.3ms`**, total `938.0ms`, 1 chunk, reply `"OK"`. |
| **Google Gemini — Embeddings (3 models)** | Local direct | **Live verified** | 3 models support `embedContent`: `gemini-embedding-001` (input limit `2048`), `gemini-embedding-2-preview` (`8192`), `gemini-embedding-2` (`8192`). Default output dimensions vs `1536` MRL override: `gemini-embedding-001` default = **`3072`** (`507.0ms`) / `output_dimensionality=1536` = **`1536`** (`776.0ms`); `gemini-embedding-2` default = **`3072`** (`597.5ms`) / `output_dimensionality=1536` = **`1536`** (`922.7ms`). Schema expects `vector(1536)` — must enforce `output_dimensionality=1536` (and check L2 normalization on truncated MRL vectors in Phase 7). |
| **Tavily Web Search API** | Local direct (`TavilySearchService`) | **Live verified** | Query `"current Python stable version"` (`basic`, `max_results=2`): `ok=true`, `status="grounded"`, `result_count=2`, `latency_ms=2160.7ms`, `error_message=null`. Default `max_results=5`, timeout `6.0s`. |
| **ElevenLabs API (read-only metadata)** | Local direct | **Blocked** | Key is configured (`true`) and recognized, **not** invalid, but scoped: `GET /v1/user/subscription` → `401 missing_permissions` (`user_read`, `768.7ms`); `GET /v1/models` → `401 missing_permissions` (`models_read`, `338.1ms`); `GET /v1/voices` → `401 missing_permissions` (`voices_read`, `323.8ms`). Quota, model availability (`scribe_v2`, `eleven_flash_v2_5`, `eleven_multilingual_v2`), and live voice listing are blocked. STT/TTS calls were not executed to avoid consuming credits. |
| **Supabase Project (`hmesepehxginplyjmejp`)** | Live MCP + unauth HTTP | **Connected** *(live DB healthy; user data tests blocked)* | MCP confirms `ACTIVE_HEALTHY`, Postgres `17.12.0.002`, region `ap-southeast-2`, 8 public tables all with RLS enabled (`conversations`: 5, `messages`: 30, others: 0). Unauth `GET /auth/v1/health` reachable (`401`, `879.5ms`, empty body). Cross-user RLS live verification **Blocked** (requires 2 test user JWTs). |
| **Google OAuth (initiation)** | Live GH Pages + Supabase | **Live verified** *(callback blocked)* | Clicking `Continue with Google` hits Supabase `/auth/v1/authorize?provider=google&redirect_to=https%3A%2F%2Frethickransam.github.io%2Fzbot%2F&prompt=select_account` → HTTP `302` → `accounts.google.com/o/oauth2/v2/auth` (`response_type=code`, `scope=email profile`) → Google sign-in identifier page. Full callback/session return **Blocked** (requires interactive Google login). |
| **GitHub Pages Frontend (`rethickransam.github.io/zbot/`)** | Deployed live (Playwright Chromium) | **Live verified** | HTTP `200`, `Last-Modified: Mon, 28 Dec 2026 09:59:32 GMT`. All 10/10 requests return `200` on desktop (`1280x800`) and mobile (`390x844`), 0 console errors/warnings, 0 `pageerrors`, 0 horizontal overflow. Baked API URL = `https://zbot-backend.onrender.com` (no localhost leaks), Supabase URL & publishable key format embedded (no legacy JWT format). SPA fallback `/zbot/nonexistent-check` serves `404.html` (HTTP `404`, mounts AuthScreen cleanly). No favicon (`<link rel="icon">` omitted; `/zbot/favicon.ico` returns `404`). |
| **Render Backend — Health, Config & Auth Guards** | Deployed live (`zbot-backend.onrender.com`) | **Connected** *(stale build)* | `GET /api/health` → `200` (`615–2374ms`, warm at probe time; `GEMINI_ERROR_DIAGNOSIS.md:30` previously noted `25697ms` cold start on free tier). `GET /api/config` → `200` (`320–512ms`). CORS allows `https://rethickransam.github.io` and rejects `https://evil.example.com` (`400`). Unauth protected endpoints return `401 unauthorized`; invalid JWT returns `401 invalid_token`. |
| **Render Backend — Sync with `main` (`23e7600`)** | Deployed live | **Failed** *(deployment drift)* | Still on **pre-`1bb0038`** build: `GET /api/voice/voices` → **`404`**, `POST /api/voice/preview` → **`404`**, `POST /api/chat` → **`404`**. `OPTIONS /api/chat/stream` with `X-Request-Id` → **`400 Disallowed CORS headers`**. `X-Request-Id` missing on responses. `client_message_id` missing from `ChatStreamRequest`; voice tuning fields missing from `VoiceSynthesizeRequest`; `gemini-flash-lite-latest` and voice catalog fields missing from `/api/config`; live config still defaults images to `gemini-2.5-flash-image` rather than `pollinations-flux`. |
| **Render Backend — Authenticated E2E (chat/search/voice)** | Deployed live | **Blocked** | No authorized production user JWT/test account available in environment. Live `/api/config` reports `web_search:true`, `voice:true`, `memory:false`, `documents:false`, `feedback:false`, `export:false`. |

---

## 3. Architecture Inventory

### 3.1 Frontend (`frontend/`)
- **Stack:** React `19.0`, Vite `6.4.6`, TypeScript `5.8.2` (`strict`, `noUnusedLocals`, `noUnusedParameters`), Tailwind CSS v4 (`@tailwindcss/vite`), `@supabase/supabase-js` `2.49.4`.
- **Build & Chunking (`frontend/vite.config.ts`):** `base` defaults to `/zbot/` on build/preview (`VITE_BASE_PATH` override). Manual vendor chunks: `vendor-react`, `vendor-supabase`, `vendor-markdown`, `vendor-icons`. Lazy-loaded modals/views: `SettingsModal`, `ImageStudio`.
- **Theming (`frontend/index.html`, `frontend/src/hooks/useTheme.ts`, `frontend/src/index.css`):** `light` / `dark` / `system` persisted in `localStorage['zchatbot-theme']` and synced to Supabase profile; anti-FOUC inline script; Pearl-White light and Obsidian Monochrome Glass dark modes; respects `prefers-reduced-motion`; monochrome `.hljs` tokens.
- **Markdown & Safety (`frontend/src/components/MarkdownRenderer.tsx`):** `react-markdown` + `remark-gfm` + `rehype-sanitize` **before** `rehype-highlight` (safe order, no `allowDangerousHtml`); `detect: false` during streaming, `detect: true` on completion; code block Copy button; external links set `target="_blank" rel="noopener noreferrer"`.
- **Key Components & Line Counts:**
  - `App.tsx` (2,438 lines): auth/session lifecycle, config/settings sync, conversations CRUD, SSE streaming, stop/regenerate, MediaRecorder + ElevenLabs STT/TTS (MSE progressive MP3, LRU Blob cache, `speechSynthesis` fallback), lazy-loaded `SettingsModal` & `ImageStudio`.
  - `MessageList.tsx` (1,288 lines): starter prompts, skeleton loader, smart auto-scroll + scroll-to-bottom button, `aria-live` status, web search progress & deduplicated citations (`SearchGroundingFooter`), Copy/Edit user prompt, Copy/Listen/Pause/Resume/Stop/Regenerate assistant actions, browser-voice fallback button.
  - `Composer.tsx` (1,096 lines): auto-resize textarea, IME guard, drag/drop/paste, `MediaRecorder` mic flow + `AudioContext` RMS silence check + detected-language pill, model selector, gated document attach button (`features.documents`), image upload `+`. Web search button removed in `b6a5a5b`.
  - `SettingsModal.tsx` (1,058 lines): focus trap, Esc, theme preview-revert on cancel; Display Name, Theme, Provider, Model, Temperature, Max Tokens, System Prompt, Reset Defaults, Web Search toggle (`#settings-web-search`), Voice & Speech section.
  - `Sidebar.tsx` (621 lines): collapsible desktop / modal mobile drawer (focus trap + Esc), New Chat, Image Studio toggle, debounced (220ms) title search, date-grouped list (`Today` / `Yesterday` / `Previous 7 Days` / `Older`), inline rename, inline delete confirmation, user footer, Settings/Theme/Sign Out.
  - `AuthScreen.tsx` (498 lines): Email/Password Sign In/Up, password toggle, resend confirmation, Google OAuth, callback error parsing & URL cleanup.
  - `lib/supabase.ts`: `persistSession: true`, `autoRefreshToken: true`, `detectSessionInUrl: true`. Note: `flowType` is unset (defaults to implicit flow; live `/auth/v1/authorize` had no `code_challenge`), while `App.tsx:510-514` strips `?code=` for PKCE.

### 3.2 Backend (`backend/app/`)
- **Framework:** FastAPI with `lifespan` shared `httpx.AsyncClient` and JWKS/Gemini prewarm (`backend/app/main.py`).
- **Middleware:**
  - `X-Request-Id` correlation middleware (`main.py:111-124`).
  - `CORSMiddleware` (`allow_origins=cfg.cors_origins_list`, `allow_credentials=True`, `allow_headers=["Authorization","Content-Type","X-Request-Id"]`, `expose_headers=["X-Request-Id"]`).
  - `SlidingWindowRateLimiter` (`middleware/rate_limit.py`): thread-safe, in-memory, 60s window, per-user + 2x per-IP.
  - Unified JSON error handlers (`middleware/errors.py`): `{"error":{"code","message","details?"}}` with `ContextVar` request ID; logs exception type only.
- **Routers (`main.py:136-142`):**
  - `health`: `GET /api/health`, `GET /api/config`
  - `auth`: `GET /api/auth/me`
  - `settings`: `GET/PATCH /api/settings`
  - `conversations`: CRUD `/api/conversations`
  - `chat`: `POST /api/chat`, `POST /api/chat/stream`, `POST /api/chat/stop`
  - `voice`: `GET /api/voice/voices`, `POST /api/voice/preview`, `POST /api/voice/transcribe`, `POST /api/voice/synthesize`
  - `images`: image endpoints (out of scope for Phases 2–14)
- **Config (`backend/app/config.py`):** Pydantic `BaseSettings` with `SecretStr` and `extra="ignore"`. Defaults in code: `llm_provider="openai"`, `llm_default_model="gpt-4o-mini"`, `llm_timeout_seconds=60`, `llm_first_token_timeout_seconds=5`, `llm_max_retries=3`, `llm_gemini_thinking_level="minimal"`, `web_search_timeout_seconds=6.0`, `feature_memory/documents/feedback/export=False`.
- **Auth (`backend/app/auth/dependencies.py`):** Verification cascade: (1) HS* via `SUPABASE_JWT_SECRET` (currently empty in `.env`), (2) asymmetric ES256/ES384/RS256/RS384/EdDSA via cached `/auth/v1/.well-known/jwks.json` (1h TTL), (3) fallback `/auth/v1/user` cached 45s by SHA-256 token hash.
- **DB Client (`backend/app/db/supabase_client.py`):** `SupabaseUserDB` calls PostgREST strictly with `apikey=anon_key` + caller's `Bearer` JWT (RLS enforced; never uses service-role key). Includes 60s in-memory profile cache per `AsyncClient`.
- **LLM & Streaming (`services/chat_service.py`, `services/llm_service.py`):** Cached `google-genai` client per `(loop, sha256(key), timeout_ms)` with `HttpRetryOptions(attempts=1)`; single jittered retry layer for `408`/burst `429`/`5xx`/network; no retry on quota exhaustion/`401`/`403`/`404`; fast fallback model; `ThinkingConfig(minimal)`; `ActiveStreamRegistry` (in-memory concurrency guard + 900s `client_message_id` idempotency); 8s SSE `: keep-alive`; partial DB checkpoints every 600 chars; `X-Accel-Buffering: no`.
- **Voice & Multilingual (`services/voice_service.py`, `services/multilingual_service.py`):** ElevenLabs `scribe_v2` STT and `eleven_flash_v2_5` streaming TTS; script and Tanglish/Hinglish/etc. detectors; `tamil -> ta` mapping while `tanglish`/`auto` omit forced ISO code.

### 3.3 Database & RLS (Live Supabase MCP + SQL Migrations)
- **Live Supabase Instance:** Project `hmesepehxginplyjmejp`, status `ACTIVE_HEALTHY`, Postgres `17.12.0.002`, region `ap-southeast-2`.
- **Recorded Migrations in Supabase History:** `initial_schema`, `harden_handle_new_user`, `add_profile_avatar`.
  - **Drift:** `004_generated_images` exists in repo and its table exists live, meaning it was **applied manually outside Supabase's recorded migration history**.
- **Public Tables (8/8 with RLS enabled):**

| Table | Live Row Count | Purpose / Notes |
|---|---:|---|
| `conversations` | `5` | Active user conversation metadata; strict `auth.uid() = user_id` RLS, `REVOKE ALL FROM anon`. |
| `messages` | `30` | Active chat messages; checks `user_id = auth.uid()` and parent `conversations.user_id = auth.uid()`; `REVOKE ALL FROM anon`. |
| `profiles` | `0` | Profile, `theme`, `settings` JSONB, `avatar_url`; strict `auth.uid() = id`; `REVOKE ALL FROM anon`. |
| `generated_images` | `0` | Image Studio metadata (out of scope); lacks explicit `REVOKE ALL FROM anon`. |
| `user_memories` | `0` | Unused R2 placeholder (`vector(1536)` + HNSW); `REVOKE ALL FROM anon`. |
| `documents` | `0` | Unused R2 placeholder; `REVOKE ALL FROM anon`. |
| `document_chunks` | `0` | Unused R2 placeholder (`vector(1536)` + HNSW); checks parent `documents.user_id = auth.uid()`; `REVOKE ALL FROM anon`. |
| `feedback` | `0` | Unused placeholder; `REVOKE ALL FROM anon`. |

- **Storage Buckets:** `user-documents` (private, folder-scoped to `auth.uid()`, unused); `z-generated-images` (private, 15MB, png/jpeg/webp, folder-scoped to `auth.uid()`).
- **Vector RPCs:** `match_user_memories` and `match_document_chunks` — both `SECURITY INVOKER SET search_path = ''` with explicit `user_id = (select auth.uid())` filters.
- **Trigger Security:** `handle_new_user()` uses `SECURITY DEFINER SET search_path = ''` and `REVOKE ALL ... FROM PUBLIC, anon, authenticated`.
- **Live Security Advisors:** **3 `WARN` findings:**
  1. `rls_auto_enable()` is executable by `anon`.
  2. `rls_auto_enable()` is executable by `authenticated`.
  3. Leaked password protection is disabled in Supabase Auth.

### 3.4 Deployment Configs
- **`render.yaml`:** Docker backend free plan, `healthCheckPath: /api/health`, `gemini-3.5-flash-lite` + `gemini-flash-lite-latest`, `LLM_GEMINI_THINKING_LEVEL=minimal`, `LLM_FIRST_TOKEN_TIMEOUT_SECONDS=5`, `LLM_MAX_RETRIES=3`, `IMAGE_PROVIDER=pollinations`, `IMAGE_MODEL=pollinations-flux`.
- **`.github/workflows/deploy-pages.yml`:** Node 22, `npm ci`, `npm test`, `npm run build` injecting `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_API_BASE_URL` from repo `vars.*`, copies `dist/index.html` to `404.html` + creates `.nojekyll`, deploys to GitHub Pages on push to `main`.
- **`docker-compose.yml`:** Local backend + frontend (`3000:80`); maps `VITE_SUPABASE_URL: ${SUPABASE_URL}` (requires `SUPABASE_*` in root `.env`).
- **`frontend/Dockerfile`:** Uses `npm install` instead of `npm ci`; sets `ARG VITE_BASE_PATH=/`.
- **`frontend/nginx.conf`:** SPA `try_files` only — no `/api` reverse proxy and no HTTP security headers.

### 3.5 Mobile Directory (`mobile/`) vs Planned Flutter Client
- **Current repo state:** `mobile/` contains a **React Native / Expo** scaffold (`expo ~58.1.3`, `expo-router ~58.1.0`, `react-native 0.88.2`, `typescript ~6.0.3`) with auth/settings/placeholder screens (`mobile/package.json`, `mobile/app.json`).
- **Locked plan:** Transition mobile client to **Flutter (Android)** after web and backend stability are achieved. Decision needed on archiving/removing the Expo scaffold when Flutter scaffolding begins.

---

## 4. Feature Gap Matrix (Phases 2–14, Excluding Image Features)

| Domain / Feature | Status | Details & Gaps |
|---|---|---|
| **Gemini Streaming SSE** | **Complete** *(Render stale)* | `llm_service.py`, `chat_service.py`, `api.ts:streamChat`, `App.tsx`; live Render still lacks `client_message_id` and `gemini-flash-lite-latest`. |
| **Cancel / Stop Generation** | **Complete** | `POST /api/chat/stop`, `ActiveStreamRegistry`, Esc/Stop button. In-memory per worker (single Render worker OK). |
| **Regenerate Response** | **Complete** | `chat_service.py:655-685` + `MessageList.tsx:504-514`. |
| **Edit User Message** | **Partial** | Only copies text back into Composer draft (`App.tsx:869-872`); does not edit/truncate/resubmit in-place. |
| **Copy Response & Code Blocks** | **Complete** | `MessageList.tsx:379-400`, `MarkdownRenderer.tsx:54-71`. |
| **Duplicate Prevention / Idempotency** | **Complete** *(local HEAD)* | `client_message_id` in local `chat_service.py` + `supabase_client.py` + `App.tsx`; **missing on live Render**. |
| **Partial-Response Recovery** | **Complete** | 600-char checkpoint flush; stop/error preserves `partial_content`; orphan `streaming` rows normalized to `error`. |
| **Conversation CRUD & Auto-Title** | **Complete** | `routers/conversations.py`, `derive_conversation_title` (max 52 chars), `Sidebar.tsx`. |
| **Rename & Delete Conversation** | **Complete** | Inline UI with confirmation in `Sidebar.tsx:375-465`. |
| **Search Conversations** | **Complete** | Debounced 220ms `GET /api/conversations?q=` (title-only `ilike`, sanitized metacharacters). |
| **Conversation Pagination** | **Partial** | Backend supports `limit` (1–100, default 50) & `offset`; frontend `listConversations` never sends them and has no "Load more" UI. |
| **Preferences Persistence** | **Complete** | `GET/PATCH /api/settings` backed by `profiles.theme` + `profiles.settings` JSONB. |
| **Feedback (Thumbs Up/Down)** | **Missing** | `public.feedback` table and `feature_feedback=False` flag only; zero routes or UI. |
| **Export Chat as Markdown** | **Missing** | `feature_export=False` flag only; zero backend or frontend code. |
| **Global Keyboard Shortcuts** | **Missing** | Only local Enter/Shift+Enter and Esc in modals/drawer/Composer/inline rename; no Ctrl/Cmd+K/N shortcuts. |
| **Tavily Web Search Toggle** | **Complete** *(dead props remain)* | Lives in `SettingsModal.tsx:770-797` per locked decision; removed from Composer toolbar in `b6a5a5b`, though unused props remain passed. |
| **Tavily Routing, Progress & Citations** | **Complete** | `web_search_service.py`, 6s timeout, 429/432/433 quota handling, untrusted-data framing, URL sanitization, `SearchGroundingFooter`. |
| **Multilingual (15 Requested Languages)** | **Partial** | **9/15** handled in `multilingual_service.py`: English, Tamil, Tanglish, Hindi, Hinglish, Telugu, Malayalam, Kannada, Bengali. **Missing** explicit aliases, target patterns, and `_STT_LANG_NAMES`: **Marathi (`mr`), Gujarati (`gu`), Punjabi (`pa`), Odia (`or`), Assamese (`as`), Urdu (`ur`)**. Missing script regexes: Gujarati (`\u0A80-\u0AFF`), Gurmukhi/Punjabi (`\u0A00-\u0A7F`), Odia (`\u0B00-\u0B7F`). Voice language selector (`schemas/voice.py:13`, `SettingsModal.tsx:96-101`) offers **only 4 options** (`auto`, `english`, `tamil`, `tanglish` — omits even Hindi). |
| **Voice Input (STT)** | **Complete** *(Render catalog stale)* | `MediaRecorder` + ElevenLabs `scribe_v2` STT (`Composer.tsx`, `voice_service.py`); browser `SpeechRecognition` API is intentionally not used. |
| **Voice Output (TTS) & Speed** | **Complete** *(Render catalog stale)* | ElevenLabs `eleven_flash_v2_5` streaming TTS (MSE progressive MP3 + Blob LRU cache + `speechSynthesis` fallback); play/pause/stop + `0.7–1.2x` speed slider. Live `/api/voice/voices` & `/api/voice/preview` return `404` due to stale Render. |
| **Voice Stability / Similarity / Style** | **Partial** | Backend env defaults & `VoiceSynthesizeRequest` support them; **no UI sliders** and omitted from `frontend/src/types/api.ts:VoiceSynthesizePayload`. |
| **Auto-Speak & Hands-Free Mode** | **Missing** | Explicitly never auto-plays responses; no toggle or turn-taking loop. |
| **Long-Term Memory** | **Missing** | Schema (`user_memories`, `match_user_memories`) + `feature_memory=False` only. Zero backend/frontend code. |
| **Document RAG** | **Missing** | Schema (`documents`, `document_chunks`, `user-documents`, `match_document_chunks`) + `feature_documents=False` + gated `Composer` UI only. Zero backend parsing/chunking/embedding code or deps; `vector(1536)` requires `output_dimensionality=1536` with Gemini embedding models (default `3072`). |
| **Settings Completeness** | **Partial** | Missing: 15-language selector, auto-speak toggle, voice stability/style sliders, Memory toggle, Account info (email/avatar), Privacy controls, Logout button (Sidebar only), Account deletion (no backend endpoint). |
| **Flutter Android Client** | **Missing** | Only React Native / Expo scaffold exists under `mobile/`. Planned after web/backend stability. |

---

## 5. Environment Variables (By Name Only — Zero Values)

### `.env.example` (57 total: 51 set, 6 empty)
- **SET (51):** `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_API_BASE_URL`, `APP_ENV`, `BACKEND_HOST`, `BACKEND_PORT`, `CORS_ORIGINS`, `LLM_PROVIDER`, `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_DEFAULT_MODEL`, `LLM_AVAILABLE_MODELS`, `LLM_DEFAULT_TEMPERATURE`, `LLM_DEFAULT_MAX_TOKENS`, `LLM_TIMEOUT_SECONDS`, `LLM_FIRST_TOKEN_TIMEOUT_SECONDS`, `LLM_GEMINI_THINKING_LEVEL`, `LLM_MAX_RETRIES`, `LLM_RETRY_BASE_DELAY_SECONDS`, `LLM_CONTEXT_WINDOW_MESSAGES`, `LLM_DEFAULT_SYSTEM_PROMPT`, `RATE_LIMIT_CHAT_PER_MINUTE`, `RATE_LIMIT_UPLOAD_PER_MINUTE`, `FEATURE_MEMORY`, `FEATURE_DOCUMENTS`, `FEATURE_FEEDBACK`, `FEATURE_WEB_SEARCH`, `FEATURE_VOICE`, `FEATURE_EXPORT`, `MAX_UPLOAD_SIZE_MB`, `EMBEDDING_MODEL`, `FEATURE_IMAGE_GENERATION`, `IMAGE_PROVIDER`, `IMAGE_MODEL`, `IMAGE_AVAILABLE_MODELS`, `IMAGE_BUCKET_NAME`, `IMAGE_MAX_UPLOAD_MB`, `IMAGE_TIMEOUT_SECONDS`, `IMAGE_SIGNED_URL_EXPIRY_SECONDS`, `ELEVENLABS_STT_MODEL`, `ELEVENLABS_TTS_MODEL`, `ELEVENLABS_VOICE_ID`, `ELEVENLABS_VOICE_SPEED_DEFAULT`, `ELEVENLABS_VOICE_STABILITY`, `ELEVENLABS_VOICE_SIMILARITY`, `ELEVENLABS_VOICE_STYLE`, `VOICE_CACHE_TTL_SECONDS`, `VOICE_CACHE_MAX_ENTRIES`, `VOICE_MAX_AUDIO_MB`
- **EMPTY (6):** `SUPABASE_JWT_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, `WEB_SEARCH_PROVIDER`, `WEB_SEARCH_API_KEY`, `DEEPAI_API_KEY`, `ELEVENLABS_API_KEY`

### `.env` (51 total: 49 set, 2 empty)
- **SET (49):** `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_API_BASE_URL`, `APP_ENV`, `BACKEND_HOST`, `BACKEND_PORT`, `CORS_ORIGINS`, `LLM_PROVIDER`, `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_DEFAULT_MODEL`, `LLM_AVAILABLE_MODELS`, `LLM_DEFAULT_TEMPERATURE`, `LLM_DEFAULT_MAX_TOKENS`, `LLM_TIMEOUT_SECONDS`, `LLM_MAX_RETRIES`, `LLM_RETRY_BASE_DELAY_SECONDS`, `LLM_CONTEXT_WINDOW_MESSAGES`, `LLM_DEFAULT_SYSTEM_PROMPT`, `RATE_LIMIT_CHAT_PER_MINUTE`, `RATE_LIMIT_UPLOAD_PER_MINUTE`, `FEATURE_MEMORY`, `FEATURE_DOCUMENTS`, `FEATURE_FEEDBACK`, `FEATURE_WEB_SEARCH`, `FEATURE_VOICE`, `FEATURE_EXPORT`, `MAX_UPLOAD_SIZE_MB`, `EMBEDDING_MODEL`, `WEB_SEARCH_PROVIDER`, `WEB_SEARCH_API_KEY`, `FEATURE_IMAGE_GENERATION`, `IMAGE_PROVIDER`, `DEEPAI_API_KEY`, `IMAGE_MODEL`, `IMAGE_AVAILABLE_MODELS`, `IMAGE_BUCKET_NAME`, `IMAGE_MAX_UPLOAD_MB`, `IMAGE_TIMEOUT_SECONDS`, `IMAGE_SIGNED_URL_EXPIRY_SECONDS`, `ELEVENLABS_API_KEY`, `ELEVENLABS_STT_MODEL`, `ELEVENLABS_TTS_MODEL`, `ELEVENLABS_VOICE_ID`, `VOICE_MAX_AUDIO_MB`, `LLM_GEMINI_THINKING_LEVEL`, `LLM_FIRST_TOKEN_TIMEOUT_SECONDS`
- **EMPTY (2):** `SUPABASE_JWT_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`
- **Absent from `.env` (present in `.env.example`):** `ELEVENLABS_VOICE_SPEED_DEFAULT`, `ELEVENLABS_VOICE_STABILITY`, `ELEVENLABS_VOICE_SIMILARITY`, `ELEVENLABS_VOICE_STYLE`, `VOICE_CACHE_TTL_SECONDS`, `VOICE_CACHE_MAX_ENTRIES`

*(Note: `.env` contains a UTF-8 BOM on its initial comment line; parsers that do not strip BOM before checking `#` may misread it as a key.)*

### `mobile/.env.example` (4 total: 2 set, 2 empty)
- **SET (2):** `EXPO_PUBLIC_API_BASE_URL`, `EXPO_PUBLIC_APP_SCHEME`
- **EMPTY (2):** `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY`

---

## 6. Duplicate / Unused Code, Missing Dependencies & Security Findings

### 6.1 Duplicate / Unused / Drifted Code
1. **`Composer.tsx:128-129` & `App.tsx:829-842,2393-2394`:** `webSearchEnabled` and `onToggleWebSearch` props remain declared and passed after `b6a5a5b` removed the Composer toggle (user decision locked: toggle stays in Settings only).
2. **`frontend/src/lib/api.ts:238`:** `sendChat()` (`POST /api/chat`) is exported and only called by unit tests—unused in app runtime code.
3. **`EMBEDDING_MODEL` env var:** Present in `.env` and `.env.example` but absent from `Settings` in `backend/app/config.py` (silently ignored via `extra="ignore"`).
4. **`backend/app/config.py:37`:** `PROVIDER_PRESETS["gemini"]["default_models"]` omits `gemini-flash-lite-latest` (present in `render.yaml:29` and `llm_service.py:131`).
5. **`backend/app/config.py:136-139` & `schemas/models.py:42`:** Python fallback defaults still point to `gemini-2.5-flash-image` instead of `pollinations-flux` (`render.yaml`).
6. **`GEMINI_ERROR_DIAGNOSIS.md:102`:** Outdated claim that fixes are not yet pushed to `origin/main` (they are at `23e7600`, awaiting Render deploy).
7. **`frontend/index.html`:** No `<link rel="icon">` defined and `frontend/public/` does not exist (`/zbot/favicon.ico` returns `404`).

### 6.2 Missing Dependencies (for Planned Phases)
- **`backend/requirements.txt`:** Missing document parsing/chunking dependencies for RAG (`pypdf`/`pdfplumber`/`pymupdf`, `python-docx`, `tiktoken` or equivalent, plus embedding helper wiring).
- **Multi-worker state (if scaling beyond 1 Render worker):** `ActiveStreamRegistry`, `SlidingWindowRateLimiter`, `VoiceAudioCache`, and `_verified_token_cache` are all in-memory per process (no Redis/shared store).

### 6.3 Security & Hardening Findings
1. **Supabase MCP Advisor (`WARN`, 3 items):**
   - `rls_auto_enable()` is executable by `anon` and `authenticated` (2 warnings) — revoke `EXECUTE` from `PUBLIC`, `anon`, `authenticated`.
   - Leaked password protection is disabled in Supabase Auth (1 warning) — enable in Supabase Dashboard Auth settings.
2. **Migration history drift:** `004_generated_images` was applied manually outside Supabase's recorded migration history (`initial_schema`, `harden_handle_new_user`, `add_profile_avatar`).
3. **Minor SQL RLS hardening gaps (defense-in-depth):**
   - `004_generated_images.sql` omits explicit `REVOKE ALL ON public.generated_images FROM anon` (unlike `001`).
   - `generated_images_update_own` does not re-check `conversation_id` ownership on `UPDATE`; `generated_images_insert_own` does not verify `parent_image_id`/`original_image_id` ownership.
   - `feedback_update_own` (`001_initial_schema.sql`) does not re-check `message_id` ownership on `UPDATE`.
4. **Rate limiter (`backend/app/middleware/rate_limit.py:13-19`):** `extract_client_ip` trusts the **first** hop of `X-Forwarded-For` (spoofable if proxy appends rather than replaces), and `_hits` never prunes empty/expired keys (slow unbounded memory growth).
5. **CORS & Public Docs (`backend/app/main.py:98-100,126-132`):** No guard forbidding `CORS_ORIGINS="*"` with `allow_credentials=True`; `/docs`, `/redoc`, and `/openapi.json` remain publicly exposed when `APP_ENV=production`.
6. **Container & Proxy Hardening:** `frontend/nginx.conf` lacks HTTP security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, CSP); `frontend/Dockerfile` uses `npm install` instead of `npm ci`.
7. **Auth Performance:** `SUPABASE_JWT_SECRET` is empty in `.env`, so backend verification relies on JWKS fetch or `/auth/v1/user` fallback (works safely, adds cold-start dependency).
8. **ElevenLabs Key Scoping:** Current key lacks `user_read`, `models_read`, and `voices_read`, preventing dynamic voice/model discovery and quota monitoring.
