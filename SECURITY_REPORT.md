# Z Chatbot — Security Report

**Report Date:** 2026-12-28  
**Repository HEAD:** `96a16b7` (merges Waves 1–3 on local `main`; not yet pushed/deployed to Render)  
**Scope:** Implemented application, database, container, and runtime security controls plus remaining risks and manual actions.  
**Data Hygiene:** Zero secrets, API keys, tokens, JWTs, emails, or private user data are included in this report.

---

## 1. Executive Summary

Z Chatbot enforces defense-in-depth across the browser client, FastAPI backend, Supabase Auth/PostgREST/Storage, and container edge: API keys remain backend-only, every PostgREST call runs under the caller's own JWT (never a service-role key), all 8 public tables enforce Row Level Security (RLS), untrusted retrieval context is framed against prompt injection, Markdown output is sanitized before syntax highlighting, CORS forbids wildcard origins with credentials, and client IP extraction/rate limiting are bounded.

Remaining operational and live-environment risks are primarily **pending deployment and Supabase configuration items**: Render is still running a stale pre-`1bb0038` build, `supabase/migrations/005_rls_hardening.sql` has not yet been applied live, Supabase security advisors flag `rls_auto_enable()` execute grants and disabled leaked password protection, runtime caches/limiters remain in-memory (single-worker), `/docs` stays public in production, and the configured ElevenLabs key is scoped (blocking read-only metadata endpoints).

---

## 2. Implemented Security Controls

| Control | Location / Artifact | Verification & Details |
|---|---|---|
| **Backend-only API keys** | `backend/app/config.py`, `frontend/src/lib/supabase.ts` | Frontend receives only `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, and `VITE_API_BASE_URL`. LLM, Tavily, ElevenLabs, and image provider keys live strictly on the backend and are never bundled into `frontend/dist/`. |
| **`SecretStr` & log redaction** | `backend/app/config.py`, `backend/app/main.py`, `backend/app/services/web_search_service.py` | Sensitive settings use Pydantic `SecretStr`. `httpx` and `httpcore` loggers are clamped to `WARNING` to prevent URL/header leakage. `_redact_secret()` strips known key prefixes and `Bearer` headers before error propagation. |
| **3-tier JWT verification** | `backend/app/auth/dependencies.py` | Every protected route verifies the caller's Bearer token via: (1) symmetric HS* check using `SUPABASE_JWT_SECRET` (when configured), (2) asymmetric ES256/ES384/RS256/RS384/EdDSA via cached `/auth/v1/.well-known/jwks.json` (1h TTL), and (3) fallback verification against `/auth/v1/user` cached 45s by SHA-256 token hash. |
| **RLS across all 8 public tables** | `supabase/migrations/001_initial_schema.sql`–`004_generated_images.sql` | Verified live via Supabase MCP: RLS is enabled on `profiles`, `conversations`, `messages`, `user_memories`, `documents`, `document_chunks`, `feedback`, and `generated_images`. `001` revokes all privileges from `anon` on the initial 7 tables. Storage buckets `user-documents` and `z-generated-images` are `public=false` and folder-scoped to `(select auth.uid())`. Vector RPCs (`match_user_memories`, `match_document_chunks`) are `SECURITY INVOKER SET search_path = ''` with explicit `user_id = (select auth.uid())` filters. `handle_new_user()` uses `SECURITY DEFINER SET search_path = ''` with `REVOKE ALL ... FROM PUBLIC, anon, authenticated`. |
| **Caller-JWT PostgREST** | `backend/app/db/supabase_client.py` | `SupabaseUserDB` sends strictly `apikey=anon_key` + the caller's `Bearer` JWT alongside explicit `user_id=eq.{user.id}` query filters. The service-role key is never used for user data access. |
| **Prompt-injection untrusted-data framing** | `backend/app/services/web_search_service.py`, `memory_service.py`, `document_service.py` | All external/retrieved context is wrapped inside explicit untrusted-data XML delimiters with instructions never to follow embedded commands: Tavily snippets (`<web_search_results>`), saved user memories (`<user_memories>`, with tag escaping and `</` neutralization), and RAG chunks (`<document_excerpts>`, with tag escaping). |
| **Safe Markdown rendering** | `frontend/src/components/MarkdownRenderer.tsx` | Uses `react-markdown` + `remark-gfm` with `rehype-sanitize` strictly **before** `rehype-highlight` (no `allowDangerousHtml`). External links set `target="_blank" rel="noopener noreferrer"`. Markdown export filters unsafe URLs. |
| **CORS `*` guard & correlation headers** | `backend/app/main.py` | `create_app()` raises `ValueError` if `"*"` is configured in `CORS_ORIGINS` while `allow_credentials=True`. Explicit methods (`GET, POST, PATCH, DELETE, OPTIONS`) and headers (`Authorization, Content-Type, X-Request-Id`) are allowed/exposed. Live negative probe confirmed `Origin: https://evil.example.com` is rejected with `400 Disallowed CORS origin`. |
| **Bounded rate-limit pruning & rightmost valid `X-Forwarded-For`** | `backend/app/middleware/rate_limit.py` | `SlidingWindowRateLimiter` (60s window, per-user + 2× per-IP) periodically prunes expired/empty buckets (`prune_interval_seconds=60.0`, `max_keys_before_prune=1024`) to prevent unbounded memory growth. `extract_client_ip()` parses hops with `ipaddress.ip_address()` and selects the rightmost trusted hop (preventing spoofing of leftmost client-supplied entries). |
| **`nginx` security headers** | `frontend/nginx.conf` | Adds `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Permissions-Policy: microphone=(self), camera=()`. |
| **Reproducible container installs** | `frontend/Dockerfile` | Replaced `npm install` with `npm ci` to enforce lockfile integrity during Docker builds. |
| **Safe OAuth redirects** | `frontend/src/components/AuthScreen.tsx`, `frontend/src/App.tsx` | `getAuthRedirectUrl()` constructs redirects dynamically for the hosted base path (`/zbot/` on GitHub Pages). Callback `error` / `error_code` / `error_description` parameters and PKCE `?code=` query strings are parsed and stripped from the URL. |
| **Document upload validation** | `backend/app/services/document_service.py` | Strict filename sanitization (strips directory components and control chars), extension allowlist (`.pdf`, `.txt`, `.md`, `.csv`), declared MIME allowlist, `%PDF-` magic-header verification for PDFs, binary null-byte rejection and strict UTF-8 decoding for text files, size limit enforcement (`413`), encrypted PDF rejection, and `MAX_PDF_PAGES=500`. |
| **No stack traces / safe error contract** | `backend/app/middleware/errors.py` | Unified JSON payload `{"error":{"code","message","details?"}}` with `ContextVar` correlation ID (`X-Request-Id`). Unhandled exceptions log only the correlation ID, HTTP method, path, and exception class name — never stack traces, request bodies, prompts, or tokens. |
| **Self-service account cleanup** | `backend/app/routers/account.py` | `DELETE /api/account` performs FK-ordered deletion strictly under the caller's JWT and returns an explicit caveat that removing the Supabase `auth.users` identity row requires an admin/service-role operation or Dashboard action. |
| **Mobile client secret hygiene** | `flutter_app/lib/config/app_config.dart` | Uses `--dart-define` placeholders only for `API_BASE_URL`, `SUPABASE_URL`, and `SUPABASE_ANON_KEY`; secret scan returned 0 hits. |
| **Additive RLS hardening SQL (local)** | `supabase/migrations/005_rls_hardening.sql` | Idempotent, guarded with `to_regprocedure`/`to_regclass`: revokes `public.rls_auto_enable()` from `PUBLIC, anon, authenticated`; revokes `anon` on `public.generated_images`; hardens `generated_images` `INSERT`/`UPDATE` policies to verify `conversation_id`, `parent_image_id`, and `original_image_id` ownership; hardens `feedback_update_own` to re-check `message_id` ownership. |

---

## 3. Automated Verification Evidence

- **Backend security & integration tests:** `python -m pytest -q` (HEAD `96a16b7`) — **225 passed in 34.18s** (includes `test_security_and_account.py`, `test_config_and_security.py`, `test_memory_and_rag.py`, and `test_wave2_integration.py`).
- **Live unauthenticated/negative probes (Render):**
  - Unauthenticated requests to `/api/conversations`, `/api/settings`, `/api/chat/stream`, `/api/images/history`, `/api/voice/transcribe`, `/api/voice/synthesize`, `/api/chat/stop`, `/api/auth/me` all returned **`401 unauthorized`**.
  - Invalid Bearer token returned **`401 invalid_token`**.
  - Negative CORS `Origin: https://evil.example.com` returned **`400 Disallowed CORS origin`**.
- **Secret scans:** Wave 1–3 commits and all 5 updated root documentation/report files were scanned with zero hits.

---

## 4. Remaining Risks & Open Security Items

| Severity | Risk / Finding | Status | Recommended Action |
|---|---|---|---|
| **High** | **Render deployment drift (pre-`1bb0038`)** | Open | `https://zbot-backend.onrender.com` does not yet run Waves 1–2 hardening (CORS `*` guard, rate-limit pruning/rightmost XFF, `X-Request-Id` middleware, `/api/feedback`, `/api/account`, `/api/chat/edit`, `/api/voice/voices`). Push `main` and redeploy Render. |
| **Medium** | **Live Supabase `rls_auto_enable()` WARN lints (`0028` / `0029`)** | Open | Live Supabase MCP advisor flags `public.rls_auto_enable()` as executable by `anon` and `authenticated` (2 `WARN` findings). Fixed in `005_rls_hardening.sql`, awaiting live application. |
| **Medium** | **Leaked password protection disabled** | Open | Live Supabase Auth advisor reports 1 `WARN`: leaked password protection is disabled. Enable it in Supabase Dashboard → Authentication → Providers / Attack Protection. |
| **Medium** | **`005_rls_hardening.sql` pending live application (+ `004` history drift)** | Open | Apply `supabase/migrations/005_rls_hardening.sql` against the live project. Reconcile `004_generated_images`, which exists live but was applied outside Supabase's recorded migration history. |
| **Medium** | **In-memory single-worker state** | Accepted for single worker | `ActiveStreamRegistry`, `SlidingWindowRateLimiter`, `VoiceAudioCache`, and `_verified_token_cache` reside in process memory. Safe on the current single Render free worker, but rate limits, stop-generation, and idempotency will not coordinate across multiple workers or replicas without Redis/shared state. |
| **Low–Medium** | **`/docs`, `/redoc`, and `/openapi.json` public in production** | Open | `backend/app/main.py` leaves OpenAPI docs enabled regardless of `APP_ENV=production` (confirmed `200` on live Render). Consider disabling or gating docs when `APP_ENV=production`. |
| **Low** | **ElevenLabs scoped API key (`401 missing_permissions`)** | Open | Read-only probes to `/v1/user/subscription`, `/v1/models`, and `/v1/voices` fail with `missing_permissions` (`user_read`, `models_read`, `voices_read`). Re-scope the key only if runtime quota/model/voice discovery is required; keep least-privilege otherwise. |
| **Low** | **Missing `Content-Security-Policy` header in `nginx.conf`** | Open | `frontend/nginx.conf` sets 4 security headers, but omits CSP (note GitHub Pages hosting ignores `nginx.conf` and uses Pages' own headers). |
| **Low** | **Empty `SUPABASE_JWT_SECRET` in local `.env`** | Informational | Backend falls back cleanly to JWKS and `/auth/v1/user`, adding an initial cold-start network dependency. |
| **Low** | **Cross-user RLS live negative tests unrun** | Blocked | Static SQL review and live MCP schema confirm RLS is enabled on all 8 tables, but runtime cross-user isolation tests require 2 authorized test user JWTs. |
