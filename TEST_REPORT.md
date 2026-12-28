# Z Chatbot — Test Report

**Report Date:** 2026-12-28  
**Repository HEAD:** `96a16b7` (merges Waves 1–3 on local `main`; not yet pushed/deployed to Render or GitHub Pages)  
**Scope:** Automated mocked tests, live direct provider probes, live deployment probes, and unrun/blocked checks.  
**Data Hygiene:** Zero secrets, API keys, tokens, JWTs, emails, or private user data are included in this report.

---

## 1. Summary Matrix

| Category | Scope | Result | Notes |
|---|---|---|---|
| **Mocked Automated Tests** | Backend `pytest` (`96a16b7`) | **PASS — 225 passed (`34.18s`)** | All external providers & Supabase mocked (baseline `23e7600` was 120 passed). |
| **Mocked Automated Tests** | Frontend `tsc --noEmit` (`96a16b7`) | **PASS — exit `0`** | Strict TypeScript, `noUnusedLocals`, `noUnusedParameters`. |
| **Mocked Automated Tests** | Frontend `vitest run` (`96a16b7`) | **PASS — 9/9 files, 90/90 passed (`26.36s`)** | Baseline `23e7600` was 7/7 files, 65/65 passed. |
| **Mocked Automated Tests** | Frontend `vite build` (`96a16b7`) | **PASS — 2120 modules (`9.81s`)** | `vite v6.4.6`; lazy chunks generated for modals/studio. |
| **Static Verification** | Flutter scaffold (`flutter_app/`, `430eacc`) | **PASS (delimiter & secret scan only)** | 10 `.dart` files balanced; 0 secret hits. SDK checks **Unrun**. |
| **Live Provider Direct Probes** | Gemini text / stream / embeddings | **PASS (with dim caveat)** | Default embedding output is `3072`; `output_dimensionality=1536` required for `vector(1536)`. |
| **Live Provider Direct Probes** | Tavily Search API | **PASS** | `2160.7ms` (`max_results=2`) and `2644.8ms` (`max_results=3`). |
| **Live Provider Direct Probes** | ElevenLabs API (read-only GETs) | **BLOCKED (`401 missing_permissions`)** | Scoped key lacks `user_read`, `models_read`, `voices_read`; STT/TTS not probed. |
| **Live Provider Direct Probes** | Supabase (`/auth/v1/health`, unauth) | **PASS (reachable)** | Expected `401` without `apikey`; MCP confirms `ACTIVE_HEALTHY`, Postgres `17.12.0.002`. |
| **Live Deployment Probes** | GitHub Pages (`rethickransam.github.io/zbot/`) | **PASS — 10/10 HTTP `200`** | Desktop + mobile clean; 0 console errors; Google OAuth redirects `302`. |
| **Live Deployment Probes** | Render Backend (`zbot-backend.onrender.com`) | **FAIL / DRIFT (stale pre-`1bb0038`)** | `/api/health` & `/api/config` `200`, but `/api/chat`, `/api/voice/voices`, `/api/voice/preview` return `404`. |
| **Unrun / Blocked** | Flutter SDK build/test & Auth-gated prod E2E | **BLOCKED** | Flutter SDK not installed locally; no production user JWTs/test accounts. |

---

## 2. Mocked Automated Tests

All tests below ran locally against the repository code with mocked external services (no real LLM, search, voice, or Supabase writes).

### 2.1 Backend (`backend/`)
- **Command:** `python -m pytest -q`
- **Result (`96a16b7` / Wave 2 integration):** **225 passed in 34.18s** (exit `0`).
- **Wave 1 targeted suites:**
  - `test_multilingual.py`, `test_multilingual_15.py`, `test_voice.py`, `test_security_and_account.py`: **136 passed in 5.25s**.
  - `test_memory_and_rag.py`, `test_config_and_security.py`, `test_conversations.py`: **14 passed in 1.29s**.
- **Wave 2 integration:** `test_wave2_integration.py` + updated `test_config_and_security.py` assertion from 4 → 15 voice languages.
- **Comparison vs Phase 1 baseline (`23e7600`):** `120 passed in 30.21s` → **`225 passed in 34.18s`** (+105 tests).

### 2.2 Frontend (`frontend/`)
- **Typecheck (`npx tsc --noEmit`):** **`TSC_EXIT=0`** (0 errors).
- **Unit & integration tests (`npx vitest run`):** **`Test Files 9 passed (9), Tests 90 passed (90), Duration 26.36s, TEST_EXIT=0`**.
  - Includes Wave 2 `rag_memory_features.test.tsx` (16/16 passed) + `streaming_integration.test.tsx` (12/12 passed).
  - Includes Wave 3 `wave3_ui.test.tsx` (9 new tests) + `voice.test.tsx` (updated assertion from 4 → 15 languages).
- **Production build (`npm run build`):** **`vite v6.4.6 ... 2120 modules transformed. ... built in 9.81s, BUILD_EXIT=0`**.
- **Comparison vs Phase 1 baseline (`23e7600`):** `7/7 files, 65/65 tests passed in 33.24s` → **`9/9 files, 90/90 tests passed in 26.36s`** (+25 tests).

### 2.3 Flutter Scaffold Static Checks (`flutter_app/`, `430eacc`)
- Secret pattern scan across 14 new files: **0 hits**.
- Python delimiter balance check across all 10 `.dart` files: **10/10 `ok=True`**.

---

## 3. Live Provider Direct Probes

Read-only direct probes executed from the local environment (no credits intentionally wasted on STT/TTS; zero secrets printed).

| Provider / Probe | Parameters | HTTP / Result | Latency | Key Finding |
|---|---|---|---:|---|
| **Gemini `generate_content`** | `gemini-3.5-flash-lite`, `ThinkingLevel.MINIMAL`, max 16 tokens | HTTP `200`, reply `"OK"` | `968.8ms` | `prompt_tokens=6`, `output_tokens=1`, `thoughts_tokens=null`. |
| **Gemini `generate_content_stream`** | `gemini-3.5-flash-lite`, max 16 tokens | HTTP `200`, 1 chunk, `"OK"` | TTFT `937.3ms` / total `938.0ms` | Streaming verified live. |
| **Gemini `models.list()`** | — | 75 models returned | `305.5ms` | All 3 configured chat models listed; 3 embedding models (`gemini-embedding-001`, `gemini-embedding-2-preview`, `gemini-embedding-2`). |
| **Gemini `embed_content` (default)** | `gemini-embedding-001`, `"hello"` | HTTP `200` | `507.0ms` | **Dim `3072`** (does **not** match `vector(1536)` schema). |
| **Gemini `embed_content` (MRL 1536)** | `gemini-embedding-001`, `output_dimensionality=1536` | HTTP `200` | `776.0ms` | **Dim `1536`** (matches `vector(1536)`; raw L2 norm `0.698243` confirmed in perf benchmark → `l2_normalize()` required). |
| **Gemini `embed_content` (default)** | `gemini-embedding-2`, `"hello"` | HTTP `200` | `597.5ms` | **Dim `3072`**. |
| **Gemini `embed_content` (MRL 1536)** | `gemini-embedding-2`, `output_dimensionality=1536` | HTTP `200` | `922.7ms` | **Dim `1536`**. |
| **Gemini `embed_content` (`.env` drift check)** | `text-embedding-3-small` | `ClientError(404)` | `359.40ms` cold / `239.42ms` warm | Local `.env` had stale non-Gemini value; `render.yaml` & `.env.example` updated to `gemini-embedding-001`. |
| **Tavily Search (probe 1)** | `basic`, `max_results=2`, `"current Python stable version"` | `ok=true`, `status="grounded"`, 2 results | `2160.7ms` | Live verified. |
| **Tavily Search (probe 2)** | `basic`, `max_results=3`, `include_answer=False` | HTTP `200`, 3 results | `2644.8ms` | Live verified. |
| **ElevenLabs `GET /v1/user/subscription`** | read-only | HTTP `401` (`missing_permissions`) | `768.7ms` | Missing `user_read`. |
| **ElevenLabs `GET /v1/models`** | read-only | HTTP `401` (`missing_permissions`) | `338.1ms` | Missing `models_read`. |
| **ElevenLabs `GET /v1/voices`** | read-only | HTTP `401` (`missing_permissions`) | `323.8ms` | Missing `voices_read`. |
| **Supabase `GET /auth/v1/health`** | unauthenticated (no `apikey`) | HTTP `401` (TLS reachable) | `879.5ms` (`#219`); `440.64ms` cold / `54.78ms` warm (`#236`) | Host reachable; expected `401` without `apikey`. Live MCP confirmed `ACTIVE_HEALTHY`, Postgres `17.12.0.002`, 8/8 public tables RLS enabled. |

---

## 4. Live Deployment Probes

### 4.1 GitHub Pages Frontend (`https://rethickransam.github.io/zbot/`)
Verified via read-only Playwright Chromium (desktop `1280×800` and mobile `390×844`):
- **HTTP & assets:** Main HTML `200`; **10/10 requests returned HTTP `200`** (HTML, JS/CSS/vendor chunks, Google Fonts, `GET https://zbot-backend.onrender.com/api/config`).
- **Errors & layout:** `0` failed requests, `0` console errors/warnings, `0` `pageerrors`, `0` horizontal overflow on desktop and mobile.
- **Bundle config:** Baked API URL = `https://zbot-backend.onrender.com` (no `localhost` URLs); Supabase host = `hmesepehxginplyjmejp.supabase.co` with publishable key format (no legacy JWT format).
- **SPA fallback (`/zbot/nonexistent-check`):** Serves `404.html` with HTTP `404`, keeps URL, mounts React `AuthScreen` cleanly, all 9 subresources return `200`.
- **Google OAuth initiation:** Clicking `Continue with Google` navigated to Supabase `/auth/v1/authorize` → HTTP `302` → `accounts.google.com/o/oauth2/v2/auth` → Google sign-in identifier page (stopped before user sign-in).
- **Minor asset note:** `frontend/index.html` defines no `<link rel="icon">`; direct HEAD to `/zbot/favicon.ico` returns `404` (0 browser console errors).

### 4.2 Render Backend (`https://zbot-backend.onrender.com`) — STALE Build
Live deployment lags behind `origin/main` (`23e7600`) and local `HEAD` (`96a16b7`); matches pre-`1bb0038` vintage:
- **`GET /api/health`:** HTTP `200` (`615–2374ms` warm; `33875.09ms` cold wake measured in perf benchmark). Response lacks `X-Request-Id`.
- **`GET /api/config`:** HTTP `200` (`320–553ms`). Reports `features: {memory:false, documents:false, feedback:false, web_search:true, voice:true, export:false}`; missing `gemini-flash-lite-latest`, voice catalog fields, and `pollinations-*`/`deepai-*` image models (still defaults to `gemini-2.5-flash-image`).
- **Stale missing routes (`404`):**
  - `GET /api/voice/voices` → **`404`**
  - `POST /api/voice/preview` → **`404`**
  - `POST /api/chat` → **`404`**
- **CORS probes:**
  - `OPTIONS /api/chat/stream` with `Origin: https://rethickransam.github.io` (without `X-Request-Id`) → **`200`**.
  - `OPTIONS /api/chat/stream` with `Access-Control-Request-Headers: Authorization,Content-Type,X-Request-Id` → **`400 Disallowed CORS headers`**.
  - Negative `Origin: https://evil.example.com` → **`400 Disallowed CORS origin`**.
- **Auth guards:** Unauthenticated protected routes → **`401 unauthorized`**; invalid Bearer token → **`401 invalid_token`**.
- **Public OpenAPI:** `GET /openapi.json` (`200`, 15 paths only) and `GET /docs` (`200`).

---

## 5. Unrun / Blocked Tests

| Item | Reason Blocked / Unrun | Required to Unblock |
|---|---|---|
| **Flutter Android (`flutter pub get`, `flutter analyze`, `flutter test`, APK build)** | **Flutter SDK not installed locally** (`flutter` not found on PATH or standard Windows directories). | Install Flutter SDK locally (or run in CI) and execute against `flutter_app/`. |
| **Authenticated production E2E** (Google OAuth callback, session restore, streaming chat, Stop/Regenerate/Edit, Tavily search UI, ElevenLabs STT/TTS via backend, multilingual response quality, authenticated Composer overflow) | Requires real user sessions / authorized production JWTs; no test accounts available in environment. | Run interactive smoke test after pushing `main` and redeploying Render. |
| **Cross-user RLS negative tests (live)** | Requires 2 distinct authorized test user JWTs against live Supabase. | Provision 2 non-production test users and assert cross-user SELECT/UPDATE/DELETE return empty/`403`. |
| **ElevenLabs metadata, quota & voice catalog probes** | Scoped API key returns `401 missing_permissions` (`user_read`, `models_read`, `voices_read`). STT/TTS not called to avoid burning credits. | Expand key permissions or test STT/TTS interactively via authenticated session. |
| **Live verification of Waves 1–3 (`96a16b7`)** | Local `main` is ahead of `origin/main`, Render is stale pre-`1bb0038`, GitHub Pages runs previous build, and `005_rls_hardening.sql` is unapplied live. | Push `main`, redeploy Render, apply `005_rls_hardening.sql`, and re-run live smoke checks. |
