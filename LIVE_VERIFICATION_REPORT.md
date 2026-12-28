# Z Chatbot — Live Verification Report

**Audit Date:** 2026-12-28 (UTC)
**Scope:** Read-only live verification of GitHub Pages frontend (`https://rethickransam.github.io/zbot/`), Render backend (`https://zbot-backend.onrender.com`), Supabase OAuth initiation (`https://hmesepehxginplyjmejp.supabase.co`), and repository alignment (`origin/main` at `23e7600`).
**Repo State:** Local `HEAD` == `origin/main` (`23e7600e6f41d965de1204aa3e253446a09b3920`, clean working tree).
**Mode:** Strictly read-only — no files modified outside this report, no commits/pushes, no Render mutations, and no authenticated production test accounts were used.

> **Security & Redaction Notice:** This report contains zero API keys, bearer tokens, JWTs, publishable/anon keys, client IDs, OAuth state values, secrets, email addresses, or private user data. Only public URLs/domains, HTTP status codes, redacted headers, latencies, schema metadata, and boolean key-presence checks are recorded.

---

## 1. Executive Summary

**Critical Root Cause — Frontend/Backend Deployment Drift:**
- **GitHub Pages (`https://rethickransam.github.io/zbot/`) is UP TO DATE** with `origin/main` (`23e7600`), serving HTML built on `Mon, 28 Dec 2026 09:59:32 GMT` and JS bundle `/zbot/assets/index-BtojGyiu.js` (`Last-Modified: Mon, 28 Dec 2026 09:59:34 GMT`). All assets, base path `/zbot/`, fonts, and public `/api/config` fetch succeed with zero console or network errors.
- **Render (`https://zbot-backend.onrender.com`) is STALE**, stuck on a pre-`1bb0038` build (consistent with `f39eceb` vintage). None of the fixes in `1bb0038`, `8151eba`, `5ead6a5`, `c30454e`, `b6a5a5b`, or `23e7600` are live.

**Immediate Live Impact:**
1. **`404 Not Found` on 3 routes called by the deployed frontend** (`frontend/src/lib/api.ts`): `POST /api/chat`, `GET /api/voice/voices`, and `POST /api/voice/preview` are missing from Render's live `/openapi.json` (only 15 paths exposed).
2. **CORS rejection on `X-Request-Id`**: `OPTIONS /api/chat/stream` with `Access-Control-Request-Headers: Authorization,Content-Type,X-Request-Id` returns **`400 Bad Request` (`Disallowed CORS headers`)**. `X-Request-Id` and `Access-Control-Expose-Headers` are absent on all live responses.
3. **Outdated model & image config on Render**: Live `GET /api/config` lacks `gemini-flash-lite-latest`, lacks `pollinations-*` / `deepai-*` image models (still defaults to `gemini-2.5-flash-image`), and lacks voice catalog fields (`default_voice_id`, `default_voice_language`, `default_voice_speed`, `voice_languages`, `voice_options`).
4. **Schema drift**: Live `ChatStreamRequest` lacks `client_message_id`; live `VoiceSynthesizeRequest` lacks `voice_language`, `speed`, `stability`, `similarity_boost`, and `style`.
5. **Auth-gated E2E tests are `BLOCKED`**: No authorized production user JWTs or test accounts exist in the environment, so authenticated flows (Gemini streaming, OAuth callback/session restore, Supabase persistence, cross-user RLS DB test, Tavily live search, ElevenLabs audio synthesis/transcription, multilingual output quality, stop/regenerate) could **not** be executed end-to-end on production and are strictly marked `BLOCKED`.
6. **RAG & long-term memory are `NOT IMPLEMENTED`**: Only database schema placeholders (`001_initial_schema.sql`), disabled feature flags (`false`), and gated composer scaffolding exist.

**Result Breakdown (20 Matrix Rows):** `5 PASS` · `5 FAIL` · `9 BLOCKED` · `1 NOT IMPLEMENTED`

---

## 2. Complete Feature Verification Matrix

| # | Feature name | Configured status | Implementation status | Live test result | Actual error | Root cause | Required fix | Files to modify | Deployment action |
|---|---|---|---|---|---|---|---|---|---|
| 1 | GitHub vs Render deployment sync | GH Pages workflow active on `push` to `main`; `render.yaml` committed | Up to date in repo (`HEAD` == `origin/main` == `23e7600`) | **FAIL** | Live Render serves pre-`1bb0038` (`f39eceb`-vintage) OpenAPI (15 paths), missing routes/headers/models from `1bb0038`–`23e7600` | Render has not deployed latest `origin/main` commit `23e7600` | Trigger latest-commit deploy on Render and verify env vars match `render.yaml` | None required for sync | Render: **Manual Deploy → Deploy latest commit** (`23e7600`); verify auto-deploy setting |
| 2 | `GEMINI_ERROR_DIAGNOSIS.md` fixes in live Render | Local `config.py` & `render.yaml` set `minimal` thinking, `5s` TTFT, `3` retries, `6s` search timeout | Implemented in `23e7600` (`llm_service.py`, `main.py`, `config.py`, `image_service.py`) | **FAIL** | None of the verifiable fixes are live (`X-Request-Id` missing & rejected, `gemini-flash-lite-latest` absent, `pollinations`/`deepai` absent, `POST /api/chat` `404`) | Stale Render build + possible stale Render env vars; also `GEMINI_ERROR_DIAGNOSIS.md:102` falsely claims fixes are not pushed | Deploy `23e7600` on Render, align Render env vars, update stale note in `GEMINI_ERROR_DIAGNOSIS.md` | `GEMINI_ERROR_DIAGNOSIS.md` (doc cleanup only) | Render: update env vars (Section 4) & redeploy latest commit |
| 3 | Frontend production API URL config | `.github/workflows/deploy-pages.yml:39-44` injects `VITE_API_BASE_URL` from repo `vars.*` | Implemented in `frontend/src/lib/api.ts:21-24` | **PASS** | None | N/A | None | None | None (already live in `index-BtojGyiu.js`) |
| 4 | Backend health, config & origin CORS endpoints | `CORS_ORIGINS` allows `https://rethickransam.github.io`; public `/api/health` & `/api/config` | Implemented in `backend/app/routers/health.py`, `backend/app/main.py` | **PASS** | None on core checks (`/api/health` `200`, `/api/config` `200`, allowed origin preflight `200`, evil origin `400`) | N/A (note: `X-Request-Id` CORS header failure tracked in row `4a`) | None for base endpoints/origin checks | None | Re-verify after Render redeploy for updated `/api/config` fields |
| 4a | `X-Request-Id` correlation & CORS header | Enabled locally in `backend/app/main.py:111-132` (`allow_headers` + `expose_headers`) | Implemented in `5ead6a5` (`backend/app/main.py:111-132`) | **FAIL** | `OPTIONS /api/chat/stream` w/ `X-Request-Id` → **`400` `Disallowed CORS headers`**; response omits `X-Request-Id` & `Access-Control-Expose-Headers` | Stale Render build predates `5ead6a5` middleware and CORS config | Deploy `23e7600` to Render so middleware & CORS expose/allow `X-Request-Id` | None | Render: redeploy latest commit |
| 4b | `POST /api/chat` (non-streaming chat endpoint) | Enabled whenever LLM is configured | Implemented in `5ead6a5`, called by `frontend/src/lib/api.ts:243` | **FAIL** | `POST /api/chat` → **`404 Not Found`** (`http_404`); absent from live `/openapi.json` | Stale Render build predates `5ead6a5` | Deploy `23e7600` to Render | None | Render: redeploy latest commit |
| 5 | Gemini real streaming (`POST /api/chat/stream`) | Live `/api/config`: `default_provider: "gemini"`, `gemini-3.5-flash-lite` / `gemini-3.5-flash`; local `.env` `LLM_API_KEY=True` | Implemented in `routers/chat.py:61`, `services/chat_service.py`, `services/llm_service.py` (SSE, retries, jitter, minimal thinking) | **BLOCKED** | Unauth probe → `401 unauthorized`; invalid JWT → `401 invalid_token`; live OpenAPI lacks `client_message_id` | No authorized production user JWT/test account available; Render `LLM_API_KEY` & streaming cannot be tested externally | Redeploy `23e7600` for `client_message_id` & retry fixes, then run authenticated streaming test | None | Render: redeploy + verify `LLM_API_KEY`, `LLM_AVAILABLE_MODELS`, thinking/TTFT env vars |
| 6a | Google OAuth initiation (redirect to Google) | Enabled in live Supabase (`hmesepehxginplyjmejp.supabase.co`); `redirect_to` set to `/zbot/` | Implemented in `AuthScreen.tsx:39-57` & `lib/supabase.ts` | **PASS** | None (stopped before entering credentials; Supabase `/auth/v1/authorize` returned `302` to `accounts.google.com/o/oauth2/v2/auth`) | N/A | None | None | None |
| 6b | Google OAuth callback & session restoration | `persistSession: true`, `autoRefreshToken: true`, `detectSessionInUrl: true` (`lib/supabase.ts:10-14`) | Implemented (`App.tsx:490-548`, `AuthScreen.tsx:129-158`); note `flowType` unset (defaults to implicit flow) while `App.tsx:510-514` strips `?code=` | **BLOCKED** | Could not complete Google sign-in without interactive user credentials | Interactive Google login required to verify callback return to `/zbot/` and reload persistence | Test interactively with real Google account; optionally set explicit `flowType` if PKCE is desired | Optional: `frontend/src/lib/supabase.ts` | Confirm Supabase Auth Redirect URLs include `https://rethickransam.github.io/zbot/` |
| 7 | Supabase conversation persistence | Live frontend points to `hmesepehxginplyjmejp.supabase.co`; backend uses anon key + caller JWT | Implemented in `routers/conversations.py` & `backend/app/db/supabase_client.py` | **BLOCKED** | Unauth `GET /api/conversations` → `401`; bad JWT → `401 invalid_token` | No authorized production JWT/test account available | Run authenticated create/read/update/delete + reload test after Render redeploy | None | Render: redeploy + verify `SUPABASE_URL`, `SUPABASE_ANON_KEY` |
| 8 | RLS & cross-user isolation (+ SQL hardening) | RLS enabled across `001`–`004` migrations; `SupabaseUserDB` never uses service-role key | Strong RLS & folder-scoped Storage implemented; 3 minor defense-in-depth hardening gaps found | **BLOCKED** | Live 2-user isolation test not runnable without 2 authorized production sessions | No pair of authorized test accounts available | Run 2-user live cross-access denial test; apply minor SQL hardening migration | New migration (e.g. `supabase/migrations/005_rls_hardening.sql`) for `004` `REVOKE anon`, `UPDATE` FK ownership checks on `generated_images` & `feedback` | Apply SQL migration to Supabase (when approved) |
| 9 | Tavily web search & citations | Live `/api/config`: `features.web_search: true`; local `.env` `WEB_SEARCH_API_KEY=True` | Implemented in `services/web_search_service.py` & `chat_service.py:1243` (untrusted framing, URL sanitization, 429/432/433 handling) | **BLOCKED** | Unauth chat blocked; Render `WEB_SEARCH_API_KEY` presence unverifiable without auth call | No authorized production JWT/test account available | Run authenticated query requiring live web search & verify inline citations | None | Render: redeploy + confirm `WEB_SEARCH_API_KEY` & `WEB_SEARCH_TIMEOUT_SECONDS=6` |
| 10a | Voice catalog & preview (`/api/voice/voices`, `/api/voice/preview`) | Live `/api/config` reports `features.voice: true`, missing voice catalog fields | Implemented in `1bb0038` (`routers/voice.py`, `routers/health.py:34-58`), called by `frontend/src/lib/api.ts:540,623` | **FAIL** | `GET /api/voice/voices` → **`404`** (`0.442s`); `POST /api/voice/preview` → **`404`**; absent from live `/openapi.json` | Stale Render build predates `1bb0038` | Deploy `23e7600` to Render | None | Render: redeploy latest commit |
| 10b | ElevenLabs TTS/audio playback (`/api/voice/synthesize`, `/api/voice/transcribe`) | Live `/api/config`: `features.voice: true`; local `.env` `ELEVENLABS_API_KEY=True` | Implemented in `routers/voice.py` & `services/voice_service.py` (`scribe_v2` STT, `eleven_flash_v2_5` TTS) | **BLOCKED** | Unauth probes → `401`; live `VoiceSynthesizeRequest` lacks `voice_language`, `speed`, `stability`, `similarity_boost`, `style` | No authorized production JWT; stale Render schema lacks new TTS params | Deploy `23e7600` to Render, then run authenticated TTS playback & STT checks | None | Render: redeploy + confirm `ELEVENLABS_API_KEY`, `ELEVENLABS_STT_MODEL`, `ELEVENLABS_TTS_MODEL`, `ELEVENLABS_VOICE_ID` |
| 11 | Tamil / Tanglish / English responses | Live `/api/config` `default_system_prompt` explicitly instructs multilingual & Tanglish fluency | Implemented in `services/multilingual_service.py` & `voice_service.py` (`tamil → ta`, omits forced ISO for `tanglish`/`auto`) | **BLOCKED** | Live response quality untested (prompt presence only confirmed via `/api/config`) | No authorized production JWT/test account available | Send live Tamil, Tanglish, and English prompts post-redeploy & verify output + TTS | None | Render: redeploy latest commit |
| 12 | Voice input & microphone permission | Live `/api/config`: `features.voice: true` | Implemented in `Composer.tsx:80-99,532-555,805-823,982-987` (click-only `getUserMedia`, error alerts, mobile controls, silence check) | **BLOCKED** | Could not test live recording → `/api/voice/transcribe` without login & interactive mic permission | Auth gate + hardware/user permission gesture required | Post-login, test mic allow, mic deny error banner, cancel, and transcribe on desktop & mobile | None | None (UI already live in GH Pages bundle) |
| 13 | Stop generation & regeneration | `POST /api/chat/stop` & `ChatStreamRequest.regenerate` exposed on live Render | Implemented in `chat_service.py:655` (regenerate), `chat_service.py:1612` (`stop_generation`); `ActiveStreamRegistry` is in-memory per process | **BLOCKED** | Unauth `POST /api/chat/stop` → `401` (`360ms`) | No authorized production JWT/test account available | Run authenticated mid-stream Stop & Regenerate checks (note single-worker limitation if scaling beyond 1 instance) | None (future multi-worker scaling would need shared registry) | Render: redeploy latest commit |
| 14 | Browser console & network errors | Live GH Pages bundle with valid prod API URL & Supabase config | Verified in Playwright Chromium on desktop (`1280×800`) & mobile (`390×844`) | **PASS** | None (`10/10` requests `200`, `0` failed requests, `0` console errors/warnings, `0` `pageerrors`, `0` horizontal overflow) | N/A (authenticated screen overflow remains untested until login) | Re-verify console/network errors on authenticated workspace after login | None | None |
| 15 | GitHub Pages base path & deployed assets | `frontend/vite.config.ts:6` sets `/zbot/`; `deploy-pages.yml:47` copies `dist/index.html` to `404.html` | Live HTML & 6 assets served under `/zbot/` (`200`); SPA fallback mounts cleanly | **PASS** | Direct HEAD `/zbot/favicon.ico` → `404` (no `<link rel="icon">` so browser triggers 0 requests); `/zbot/nonexistent-check` returns HTTP `404` document w/ SPA mounted + 1 expected browser 404 resource log | Normal GitHub Pages behavior (`404.html` fallback); no favicon file in `frontend/public/` | Optional: add `<link rel="icon">` + favicon asset | Optional: `frontend/index.html`, `frontend/public/favicon.ico` | Optional push to `main` (auto-deploys GH Pages) |
| 16 | RAG & long-term memory | `feature_memory=false`, `feature_documents=false` (live & local) | DB schema/RPC placeholders only (`001_initial_schema.sql`); zero backend routers/services/embeddings; `App.tsx` passes no `onAttachFile` | **NOT IMPLEMENTED** | N/A (feature intentionally disabled) | R2/future module not built yet (only `pgvector` schema & gated UI scaffolding exist) | Implement upload, chunking, embedding, retrieval, fact extraction, API routes, & frontend wiring when scoped | Backend: new RAG/memory service + routers + `main.py`; Frontend: `App.tsx` + API client | Keep flags `false` until implemented & tested |

---

## 3. Detailed Evidence

### 3.1 Git vs GitHub Pages vs Render Drift
- **Repo / `origin/main`:** `23e7600e6f41d965de1204aa3e253446a09b3920` (clean working tree).
- **Recent commits absent from live Render:**
  - `23e7600` — minimal thinking, `5s` TTFT, `6s` search timeout (`backend/app/config.py:98,102,127`, `render.yaml:30-34`).
  - `b6a5a5b`, `c30454e`, `5ead6a5` — Gemini error handling, jittered retry, `X-Request-Id` middleware & CORS expose/allow, `POST /api/chat`.
  - `8151eba` — Pollinations/DeepAI image providers (`backend/app/services/image_service.py`) & voice fallback.
  - `1bb0038` — `/api/voice/voices` & `/api/voice/preview`.
  - `f39eceb` — Render blueprint vintage matching live Render behavior.
- **Stale doc note:** `GEMINI_ERROR_DIAGNOSIS.md:102` states changes are *"not yet pushed to GitHub (`origin/main`)"* and cites older `LLM_GEMINI_THINKING_LEVEL=off` and `LLM_FIRST_TOKEN_TIMEOUT_SECONDS=10` settings. All fixes **are** pushed to `origin/main`, and `23e7600` updated those settings to `minimal` and `5`.

### 3.2 Live Render HTTP Probes (`https://zbot-backend.onrender.com`)
| Request | Status | Latency | Key Headers / Response Findings |
|---|---|---|---|
| `GET /api/health` | `200` | `1578ms`, `1109ms`, `615ms` (audit #211); `2374ms` cold / `1061ms` repeat (audit #212) | `{"status":"ok","app":"Z Chatbot API","version":"1.0.0"}`; `server: cloudflare`, `x-render-origin-server: uvicorn`, `cf-cache-status: DYNAMIC`, `vary: Origin,Accept-Encoding`, `rndr-id` present; **`X-Request-Id` absent** (even when sent), **`Access-Control-Expose-Headers` absent**. (Historical note: `GEMINI_ERROR_DIAGNOSIS.md:30` recorded a `25697ms` cold-start timeout on Render Free.) |
| `GET /api/config` | `200` | `320–348ms` | `default_provider: "gemini"`, `default_model: "gemini-3.5-flash-lite"`, `providers[0].models: ["gemini-3.5-flash-lite","gemini-3.5-flash"]` (missing `gemini-flash-lite-latest`), `default_image_model: "gemini-2.5-flash-image"`, `image_models: ["gemini-2.5-flash-image","gemini-3.1-flash-lite-image","gemini-3.1-flash-image","gemini-3-pro-image"]` (no `pollinations-*`/`deepai-*`), `features: {memory:false, documents:false, feedback:false, web_search:true, voice:true, export:false}`, `image_generation_enabled: true`, `image_aspect_ratios: ["1:1","16:9","9:16","4:3","3:4"]`, multilingual `default_system_prompt` present; **missing voice catalog fields** (`default_voice_id`, `default_voice_language`, `default_voice_speed`, `voice_languages`, `voice_options`). |
| `GET /openapi.json` | `200` | — | Exposes only **15 paths**. Missing: `/api/chat`, `/api/voice/voices`, `/api/voice/preview`. `VoiceSynthesizeRequest` lacks `voice_language`, `speed`, `stability`, `similarity_boost`, `style`. `ChatStreamRequest` lacks `client_message_id`. |
| `GET /docs` | `200` | — | Public Swagger UI live. |
| `GET /api/voice/voices` | **`404`** | `442ms` | `{"error":{"code":"http_404","message":"Not Found"}}`. Called by `frontend/src/lib/api.ts:540`. |
| `POST /api/voice/preview` | **`404`** | — | Missing from live OpenAPI. Called by `frontend/src/lib/api.ts:623`. |
| `POST /api/chat` | **`404`** | `513ms` | Missing from live OpenAPI. Called by `frontend/src/lib/api.ts:243`. |
| `OPTIONS /api/chat/stream` (allowed `Origin: https://rethickransam.github.io`, `ACRH: authorization,content-type`) | `200` | `342–348ms` | `access-control-allow-origin: https://rethickransam.github.io`, `access-control-allow-credentials: true`, `access-control-allow-methods: GET, POST, PATCH, DELETE, OPTIONS`, `access-control-allow-headers: Accept, Accept-Language, Authorization, Content-Language, Content-Type`. |
| `OPTIONS /api/chat/stream` (`ACRH: Authorization,Content-Type,X-Request-Id`) | **`400`** | — | Body: `Disallowed CORS headers`. |
| `OPTIONS /api/chat/stream` (`Origin: https://evil.example.com`) | `400` | `353ms` | Body: `Disallowed CORS origin`. |

### 3.3 Live Auth Guard Probes (Unauthenticated & Invalid JWT)
| Endpoint | Auth Case | Status | Latency | Error Code |
|---|---|---|---|---|
| `GET /api/conversations` | No token | `401` | `373ms` | `unauthorized` |
| `GET /api/settings` | No token | `401` | `317ms` | `unauthorized` |
| `POST /api/chat/stream` | No token | `401` | `1151ms` | `unauthorized` |
| `GET /api/images/history` | No token | `401` | `311ms` | `unauthorized` |
| `POST /api/voice/transcribe` | No token | `401` | `1033ms` | `unauthorized` |
| `POST /api/voice/synthesize` | No token | `401` | `359ms` | `unauthorized` |
| `POST /api/chat/stop` | No token | `401` | `360ms` | `unauthorized` |
| `GET /api/auth/me` | No token | `401` | — | `unauthorized` |
| `GET /api/conversations` | Invalid Bearer JWT | `401` | `327ms` | `invalid_token` |
| `GET /api/auth/me` | Invalid Bearer JWT | `401` | — | `invalid_token` |

### 3.4 Local Key / Test-Account Presence (Boolean Only)
- **Process env test accounts/JWTs** (`TEST_USER_*`, `TEST_JWT`, `TEST_ACCESS_TOKEN`, `SUPABASE_TEST_*`, `E2E_*`, `AUTH_TOKEN`): **all `False`**.
- **Process env upstream keys**: **all `False`**.
- **Local `.env` boolean presence** (not used for live upstream calls; does not prove Render env):
  - Present (`True`): `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `LLM_API_KEY`, `WEB_SEARCH_API_KEY`, `ELEVENLABS_API_KEY`, `DEEPAI_API_KEY`.
  - Unset (`False`): `SUPABASE_JWT_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`.
  - Non-secret local flags: `LLM_PROVIDER=gemini`, `LLM_DEFAULT_MODEL=gemini-3.5-flash-lite`, `FEATURE_WEB_SEARCH=true`, `WEB_SEARCH_PROVIDER=tavily`, `FEATURE_VOICE=true`, `FEATURE_IMAGE_GENERATION=true`, `IMAGE_PROVIDER=pollinations`, `IMAGE_MODEL=pollinations-flux`, `ELEVENLABS_STT_MODEL=scribe_v2`, `ELEVENLABS_TTS_MODEL=eleven_flash_v2_5`.

### 3.5 Live GitHub Pages & Playwright Chromium Audit (`https://rethickransam.github.io/zbot/`)
- **Document & Bundle:**
  - `GET /zbot/` → `200` (`1780ms`), `Last-Modified: Mon, 28 Dec 2026 09:59:32 GMT`, `title="Z Chatbot"`, `h1="Z Chatbot"`, default `html.dark`, no "Configuration needed" banner.
  - `/zbot/assets/index-BtojGyiu.js` → `200` (`370752` bytes, `Last-Modified: Mon, 28 Dec 2026 09:59:34 GMT`). Confirmed baked values: base path `/zbot/`, `VITE_API_BASE_URL=https://zbot-backend.onrender.com` (zero `localhost:*` URLs), Supabase host `https://hmesepehxginplyjmejp.supabase.co`, publishable key format present (redacted; no legacy JWT embedded).
- **Network & Console (Desktop `1280×800` & Mobile `390×844`):**
  - `10/10` requests returned HTTP `200`: `/zbot/`, `index-BtojGyiu.js`, `index-BJ6Q1gJP.css`, `vendor-icons-Bf6XyPWO.js`, `vendor-markdown-mrqpgmN9.js`, `vendor-react-DibfYD7n.js`, `vendor-supabase-ptLrTJHV.js`, Google Fonts CSS, `Plus Jakarta Sans` `.woff2`, and `GET https://zbot-backend.onrender.com/api/config`.
  - `0` failed requests, `0` console errors/warnings, `0` `pageerrors`.
  - Viewport overflow: Desktop `docScrollWidth=1280 <= innerWidth=1280` (`docScrollHeight=800`); Mobile `docScrollWidth=390 <= innerWidth=390` (`docScrollHeight=844`).
- **Favicon & SPA Fallback:**
  - `frontend/index.html` defines no `<link rel="icon">`, so browsers do not request a favicon (`0` console errors). Direct `HEAD /zbot/favicon.ico` → `404` (`frontend/public/` absent).
  - `GET /zbot/nonexistent-check` → HTTP `404` document (`404.html` copied from `dist/index.html`), URL preserved, all `9` subresources `200`, React SPA mounts AuthScreen (`h1=["Z Chatbot"]`), `0` `pageerrors`, `1` expected console `404` resource log.
- **Auth UI & Google OAuth Initiation (stopped prior to login):**
  - `Sign In` / `Create Account` tabs, email/password inputs, show-password button, theme toggle (`dark → light → dark`), and enabled `Continue with Google` button render properly on desktop and mobile.
  - Clicking `Continue with Google` triggered `GET https://hmesepehxginplyjmejp.supabase.co/auth/v1/authorize?provider=google&redirect_to=https%3A%2F%2Frethickransam.github.io%2Fzbot%2F&prompt=select_account` → **`302`** → `https://accounts.google.com/o/oauth2/v2/auth` (`redirect_uri=https://hmesepehxginplyjmejp.supabase.co/auth/v1/callback`, `response_type=code`, `scope=email profile`, `prompt=select_account`; client ID & state redacted) → rendered Google sign-in page (`accounts.google.com/v3/signin/identifier`).

### 3.6 Supabase RLS & Migration Audit (Static SQL Inspection)
- `supabase/migrations/001_initial_schema.sql`:
  - `profiles`, `conversations`, `messages`, `user_memories`, `documents`, `document_chunks`, `feedback` all have RLS enabled and `REVOKE ALL FROM anon`.
  - `messages` checks `user_id = auth.uid()` AND `EXISTS` on parent `conversations.user_id = auth.uid()` (`SELECT`/`INSERT`/`UPDATE WITH CHECK`); `document_chunks` verifies parent `documents.user_id = auth.uid()`.
  - Vector RPCs (`match_user_memories`, `match_document_chunks`) are `SECURITY INVOKER SET search_path = ''` with explicit `user_id = (select auth.uid())` filters.
  - Storage bucket `user-documents`: `public=false`, folder-scoped via `(select auth.uid())::text = (storage.foldername(name))[1]`.
- `002_harden_handle_new_user.sql` & `003_add_profile_avatar.sql`: `handle_new_user()` uses `SECURITY DEFINER SET search_path = ''` with `REVOKE ALL ... FROM PUBLIC, anon, authenticated`.
- `004_generated_images.sql`: `generated_images` RLS enabled with `auth.uid() = user_id`; `INSERT` checks optional `conversation_id` ownership. Storage `z-generated-images`: `public=false`, 15MB, png/jpeg/webp, folder-scoped to `auth.uid()`.
- **Backend client (`backend/app/db/supabase_client.py`):** `SupabaseUserDB` calls PostgREST strictly with the anon key + caller's Bearer JWT (never service-role key) plus explicit `user_id=eq.{user.id}` filters.
- **Minor SQL hardening gaps (defense-in-depth, not active cross-user leaks):**
  1. `004_generated_images.sql` omits explicit `REVOKE ALL ON public.generated_images FROM anon` (unlike `001_initial_schema.sql`).
  2. `generated_images_update_own` does not re-check `conversation_id` ownership on `UPDATE`; `generated_images_insert_own` does not verify `parent_image_id` / `original_image_id` belong to `auth.uid()`.
  3. `feedback_update_own` (`001_initial_schema.sql`) does not re-verify `message_id` ownership on `UPDATE`.

### 3.7 RAG & Long-Term Memory Check
- Flags: `feature_memory=false`, `feature_documents=false` (live Render, `backend/app/config.py:115-116,219-220`, `backend/app/schemas/models.py:18-19`, `frontend/src/App.tsx:184-185`).
- Database: unused R2 placeholders in `001_initial_schema.sql` (`pgvector` `:8`, `user_memories` `:136-156`, `documents` `:160-183`, `document_chunks` `:187-212`, `user-documents` `:413-446`, `match_user_memories` `:452-479`, `match_document_chunks` `:481-517`). Migrations `002`–`004` do not add RAG/memory features.
- Backend: routers in `backend/app/main.py:136-142` are only `health`, `auth`, `settings`, `conversations`, `chat`, `images`, `voice`. Zero code hits for RAG, retrieval, embeddings, `user_memories`, `document_chunks`, or `/(documents|memor)` routes. (`SESSION_MEMORY_REFERENCE_PATTERN` at `llm_service.py:102` only handles in-session pronoun follow-ups.)
- Frontend: `Composer.tsx:110,390,484,1021-1036` has gated UI scaffolding behind `features.documents`, but `App.tsx` does not pass `onAttachFile` and has zero document/memory API calls.

### 3.8 Historical Local Test Context (Not Live Production Evidence)
Per `GEMINI_ERROR_DIAGNOSIS.md:85-96` (pre-audit local runs; does **not** upgrade any live `BLOCKED` status): backend pytest reported `120 passed in 27.66s`, frontend vitest reported `7/7` files / `62/62` passed (`tsc --noEmit` exit `0`), and `phase6_live_checks.py` exercised local `POST /api/chat` and `POST /api/chat/stream` against Gemini with an in-memory DB mock.

---

## 4. Required Render Environment & Redeployment Changes

> **Action NOT applied** (read-only audit). Apply these manually in the Render dashboard for service `zbot-backend`.

### 4.1 Environment Variables to Align with `render.yaml` (`23e7600`)
Non-secret runtime config values from `render.yaml`:
- `APP_ENV=production`
- `CORS_ORIGINS=https://rethickransam.github.io,http://localhost:5173`
- `LLM_PROVIDER=gemini`
- `LLM_DEFAULT_MODEL=gemini-3.5-flash-lite`
- `LLM_AVAILABLE_MODELS=gemini-3.5-flash-lite,gemini-flash-lite-latest,gemini-3.5-flash`
- `LLM_GEMINI_THINKING_LEVEL=minimal` *(supersedes stale `off` in `GEMINI_ERROR_DIAGNOSIS.md:102`)*
- `LLM_FIRST_TOKEN_TIMEOUT_SECONDS=5` *(supersedes stale `10` in `GEMINI_ERROR_DIAGNOSIS.md:102`)*
- `LLM_MAX_RETRIES=3`
- `FEATURE_WEB_SEARCH=true`
- `WEB_SEARCH_PROVIDER=tavily`
- `FEATURE_IMAGE_GENERATION=true`
- `IMAGE_PROVIDER=pollinations`
- `IMAGE_MODEL=pollinations-flux`
- `IMAGE_AVAILABLE_MODELS=pollinations-flux,pollinations-turbo,deepai-standard,deepai-hd,deepai-genius,gemini-2.5-flash-image`
- `FEATURE_VOICE=true`
- `ELEVENLABS_STT_MODEL=scribe_v2`
- `ELEVENLABS_TTS_MODEL=eleven_flash_v2_5`
- `ELEVENLABS_VOICE_ID` *(keep configured premade voice ID per `render.yaml:59`)*

Secret env vars (`sync: false` in `render.yaml` — verify present and valid in Render without exposing values):
- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- `SUPABASE_JWT_SECRET` *(if used for local HS256 verification)*
- `SUPABASE_SERVICE_ROLE_KEY` *(if configured; note `SupabaseUserDB` does not use it)*
- `LLM_API_KEY`
- `WEB_SEARCH_API_KEY`
- `ELEVENLABS_API_KEY`

### 4.2 Redeploy Steps
1. Open Render Dashboard → **`zbot-backend`** → **Environment** → verify/update the non-secret vars above and confirm secret vars are populated.
2. Go to **Manual Deploy → Deploy latest commit** and confirm Render builds commit **`23e7600`** (`23e7600e6f41d965de1204aa3e253446a09b3920`).
3. Check **Settings → Build & Deploy → Auto-Deploy** to determine why pushes to `main` stopped triggering deploys.
4. Immediately re-run public smoke checks:
   - `GET /api/health` returns `200` with response header **`X-Request-Id`**.
   - `OPTIONS /api/chat/stream` with `Origin: https://rethickransam.github.io` and `Access-Control-Request-Headers: Authorization,Content-Type,X-Request-Id` returns **`200`** (no longer `400`).
   - `GET /api/config` includes `gemini-flash-lite-latest`, `pollinations-*`/`deepai-*`, and voice catalog fields (`voice_options`, `voice_languages`, `default_voice_id`).
   - `GET /openapi.json` includes `/api/chat`, `/api/voice/voices`, `/api/voice/preview`, `ChatStreamRequest.client_message_id`, and `VoiceSynthesizeRequest` voice tuning fields.
   - `GET /api/voice/voices`, `POST /api/voice/preview`, and `POST /api/chat` return `401` (not `404`) when unauthenticated.
5. Update stale line **`GEMINI_ERROR_DIAGNOSIS.md:102`** to reflect that fixes are pushed to `origin/main` (`23e7600`) and reference `minimal` / `5s` instead of `off` / `10s`.

---

## 5. Recommended Next Verification Steps (Post-Redeploy)

Run these authenticated checks against `https://rethickransam.github.io/zbot/` + `https://zbot-backend.onrender.com` after completing Section 4:

- [ ] **Smoke / Drift Gate:** Verify `X-Request-Id` echoed & exposed, `X-Request-Id` CORS preflight `200`, updated `/api/config` models & voice options, and `401` (not `404`) on `/api/chat`, `/api/voice/voices`, `/api/voice/preview`.
- [ ] **Google OAuth Callback & Reload Restore:** Complete real Google sign-in, confirm redirect back to `https://rethickransam.github.io/zbot/`, verify URL cleanup, and refresh page to confirm session persists.
- [ ] **Gemini Streaming & Non-Streaming:** Send short and long prompts via `POST /api/chat/stream` and `POST /api/chat`; confirm incremental SSE chunks, `X-Request-Id`, and clean completion (no `503`/`ReadTimeout` failures).
- [ ] **Stop & Regenerate:** Start a long response, click **Stop** (`POST /api/chat/stop`), confirm stream halts cleanly without dangling UI state, then click **Regenerate** and confirm clean replacement.
- [ ] **Supabase Persistence:** Create, rename, reload, and delete a conversation; confirm messages survive full browser reload.
- [ ] **Cross-User RLS Isolation (2 accounts):** Using Account A and Account B sessions, confirm B receives empty/denied results when accessing A's conversation IDs, messages, generated images, and storage objects.
- [ ] **Tavily Web Search & Citations:** Ask a current-events query with web search enabled; verify search tool executes, sources/citations render with sanitized links, and no quota errors occur.
- [ ] **ElevenLabs Voice Catalog, Preview & TTS:** Open voice settings, confirm `/api/voice/voices` populates choices, test `/api/voice/preview`, and synthesize/play back an assistant reply with `voice_language` & `speed`.
- [ ] **Microphone Input & STT:** On desktop and mobile, test mic permission allow → record → Stop & Transcribe (`/api/voice/transcribe`), plus cancel and mic-denied alert banner (`role="alert"`).
- [ ] **Multilingual Responses:** Send Tamil, Tanglish, and English prompts; verify natural matching replies and Tamil/Tanglish TTS pronunciation behavior.
- [ ] **Authenticated Console & Mobile Layout:** Verify `0` console/network errors and `0` horizontal overflow on desktop (`1280×800`) and mobile (`390×844`) with an active chat thread and open Composer controls.
- [ ] **Optional Cleanup:** Add `supabase/migrations/005_rls_hardening.sql` for the 3 minor defense-in-depth SQL gaps, add `<link rel="icon">` + favicon, and update `GEMINI_ERROR_DIAGNOSIS.md:102`.

---

## 6. Reference Artifacts
- Live read-only screenshots captured during Playwright audit (`frontend-verifier`):
  - `C:\Users\rethi\.gemini\antigravity\brain\fb24d08b-1197-455c-825b-c9a450398e44\live_desktop.png`
  - `C:\Users\rethi\.gemini\antigravity\brain\fb24d08b-1197-455c-825b-c9a450398e44\live_mobile.png`
- Prior diagnosis doc: [GEMINI_ERROR_DIAGNOSIS.md](file:///c:/Users/rethi/OneDrive/เอกสาร/Desktop/Z-bot/GEMINI_ERROR_DIAGNOSIS.md)
- Render blueprint: [render.yaml](file:///c:/Users/rethi/OneDrive/เอกสาร/Desktop/Z-bot/render.yaml)
