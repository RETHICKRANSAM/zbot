# Z Chatbot — Feature Status (Phases 1–14)

**Status Date:** 2026-12-28  
**Repository HEAD:** `96a16b7` (Waves 1–3 merged on local `main`; not yet pushed to `origin/main` or deployed to Render / GitHub Pages)  
**Locked Decisions:** Obsidian Monochrome Glass (dark) + Pearl-White (light) theme; Web Search toggle lives in **Settings only**; Flutter Android client scaffolded in `flutter_app/` (existing `mobile/` Expo scaffold left untouched); image generation/editing features **Skipped** (excluded from Phases 2–14 scope).

---

## Status Legend

- **Complete** — Implemented in local repository `HEAD` (`96a16b7`) with passing automated checks.
- **Live Verified** — Exercised against the real provider or deployed environment and confirmed working.
- **Blocked** — Cannot execute/verify due to missing SDK, credentials, scoped API key, test session, or stale deployment.
- **Skipped** — Explicitly excluded from this implementation scope.
- **Manual Action Required** — Requires operator/user action outside local repository edits.

---

## Phase 1–14 Status Matrix

| Phase | Domain / Feature | Local Code & Tests | Live / Production Status | Notes |
|---:|---|---|---|---|
| **1** | **Baseline Audit & Discovery** (`PROJECT_AUDIT.md`, `LIVE_VERIFICATION_REPORT.md`) | **Complete** | **Live Verified** *(read-only probes)* | Identified stale Render build, schema-only RAG/memory, 3072 vs 1536 embedding dim mismatch, ElevenLabs scoped key, Supabase WARN lints, and `mobile/` Expo mismatch. |
| **2** | **Backend Hardening & Edge Security** (rate-limit pruning, rightmost valid `X-Forwarded-For`, CORS `*` guard, `nginx.conf` headers, `npm ci`, `GEMINI_ERROR_DIAGNOSIS.md` fix) | **Complete** (`8b18913`, `335ed1a`) | **Blocked** *(Render stale pre-`1bb0038`)* | All verified in `pytest` (`test_security_and_account.py`, `test_config_and_security.py`). Pending push & Render deploy. |
| **3** | **Chat Core, Streaming SSE, Stop, Regenerate, Edit & Idempotency** (`POST /api/chat`, `/api/chat/stream`, `/api/chat/stop`, `/api/chat/edit`, `client_message_id`, partial recovery) | **Complete** (`335ed1a`, `2399f6c`, `c4c837a`) | **Blocked** *(auth + Render stale)* | In-place user message edit + truncation wired in UI/API with draft-copy fallback. Gemini direct streaming **Live Verified** (`937.3ms` / `1067–1751ms` TTFT). Live Render returns `404` on `POST /api/chat` and lacks `client_message_id`. |
| **4** | **Conversations UX** (CRUD, auto-title, rename, delete, search, pagination `limit`/`offset` + `Load more`, Markdown export, global shortcuts `Ctrl/Cmd+K`, `Alt+N`, `Ctrl/Cmd+,`, `Esc`) | **Complete** (`2399f6c`, `c4c837a`) | **Blocked** *(auth session)* | Pure Markdown export with safe URL filtering & Blob download. Global shortcuts respect open modals. |
| **5** | **Tavily Web Search** (Settings-only toggle, routing, progress, citations, untrusted `<web_search_results>` framing, 6s timeout, quota handling) | **Complete** *(pre-existing + locked)* | **Live Verified** *(direct API)* / **Blocked** *(backend E2E)* | Direct Tavily probes passed (`2160.7ms`, `2644.80ms`). Toggle strictly in `SettingsModal` only. |
| **6** | **15-Language Multilingual Support** (`auto`, `english`, `tamil`, `tanglish`, `hindi`, `telugu`, `malayalam`, `kannada`, `bengali`, `marathi`, `gujarati`, `punjabi`, `odia`, `assamese`, `urdu`) | **Complete** (`8b18913`, `335ed1a`, `2399f6c`, `c4c837a`) | **Blocked** *(auth + Render stale)* | Includes Devanagari danda exclusion (`\u0964/\u0965`), ISO aliases, transliteration cues, spoken guidance, and 15-lang voice selector (`test_multilingual_15.py`). |
| **7** | **Long-Term Memory & Document RAG** (`EmbeddingService` w/ `output_dimensionality=1536` + L2 norm, `MemoryService`, `DocumentService`, `MemoriesModal`, `DocumentsModal`, SSE `document_citations`, flags `feature_memory`/`feature_documents` default `false`) | **Complete** (`3bb6260`, `335ed1a`, `2399f6c`, `c4c837a`) | **Live Verified** *(Gemini embed dim 1536 direct)* / **Blocked** *(flags off, auth, `.env` drift)* | `pypdf` 6.9.2 installed; safe upload validation + untrusted framing (`<user_memories>`, `<document_excerpts>`). Flags intentionally remain `false` until opted in and live Render is updated. |
| **8** | **Voice Input/Output & ElevenLabs** (`MediaRecorder` + Scribe v2 STT, Web Speech API 15-lang fallback, `eleven_flash_v2_5` TTS, speed/stability/style sliders, auto-speak on new replies only, 15-lang preview catalog) | **Complete** (`8b18913`, `2399f6c`, `c4c837a`) | **Blocked** *(ElevenLabs scoped key `401`, Render `404`, auth)* | Read-only ElevenLabs probes hit `401 missing_permissions` (`user_read`, `models_read`, `voices_read`). Live Render returns `404` on `/api/voice/voices` and `/api/voice/preview`. |
| **9** | **Feedback, Account & Privacy** (`POST/GET /api/feedback`, `GET /api/account/export` JSON/MD, `DELETE /api/account` caller-JWT FK-ordered cleanup, SettingsModal Account/Privacy, Logout) | **Complete** (`8b18913`, `335ed1a`, `2399f6c`, `c4c837a`) | **Blocked** *(auth + Render stale)* | `FEATURE_FEEDBACK=true` & `FEATURE_EXPORT=true` set in `render.yaml` & `.env.example`. `DELETE /api/account` includes explicit `auth.users` deletion caveat. |
| **10** | **Security & RLS Hardening** (`005_rls_hardening.sql`, `SECURITY_REPORT.md`) | **Complete** (`3bb6260`, local SQL) | **Manual Action Required** | Live Supabase has RLS on 8/8 tables, but 3 `WARN` advisors remain (`rls_auto_enable()` grants + leaked password protection) and `005_rls_hardening.sql` is pending live apply. |
| **11** | **Performance Baselines & Bundle Optimization** (`PERFORMANCE_REPORT.md`, lazy-loaded modals) | **Complete** | **Live Verified** *(direct & Render unauth)* | Exact TTFT, embedding norm (`0.698243`), Tavily, Supabase, Render cold/warm, local TestClient, and pre-/post-Wave-3 bundle tables recorded. |
| **12** | **Automated Verification** (`TEST_REPORT.md`) | **Complete** | **Live Verified** *(GH Pages 10/10 `200`, Google OAuth `302`)* | Backend `pytest` **225 passed (`34.18s`)**; Frontend `tsc` exit `0`, `vitest` **9/9 files / 90/90 passed (`26.36s`)**, `vite build` **2120 modules (`9.81s`)**. |
| **13** | **Documentation & Release Readiness** (5 root docs updated, 11-doc index in `README.md`) | **Complete** | **Live Verified** *(GH Pages)* / **Blocked** *(Render stale)* | GitHub Pages serves previous build cleanly (`10/10` HTTP `200`); push `main` to publish Waves 1–3. |
| **14** | **Flutter Android Client** (`flutter_app/`, 14 files, `--dart-define` config, Obsidian/Pearl themes, full API/chat/settings/auth UI) | **Complete** *(scaffold `430eacc`)* | **Blocked** *(Flutter SDK missing locally)* | Delimiter balance check (10/10 `.dart`) & secret scan (0 hits) passed. `flutter pub get`, `analyze`, `test`, and APK build not run. Existing `mobile/` Expo scaffold untouched. |
| — | **Image Generation / Editing** (`ImageStudio`, Pollinations/DeepAI/Gemini image models, `z-generated-images` bucket) | **Skipped** | **Skipped** | Explicitly excluded from Phases 2–14 scope. |

---

## Manual Actions Required

1. **Push `main` to GitHub (`origin/main`)** — publishes Waves 1–3 (`96a16b7`) to trigger GitHub Pages deployment (`.github/workflows/deploy-pages.yml`) and make code visible to Render.
2. **Redeploy Render (`zbot-backend.onrender.com`) & sync env vars** — resolves stale pre-`1bb0038` build (`404` on `/api/chat`, `/api/voice/voices`, `/api/voice/preview`; missing `X-Request-Id` CORS header). Ensure `EMBEDDING_MODEL=gemini-embedding-001`, `EMBEDDING_DIMENSIONS=1536`, `FEATURE_FEEDBACK=true`, `FEATURE_EXPORT=true`, and set `FEATURE_MEMORY`/`FEATURE_DOCUMENTS` only when ready to enable RAG/Memory.
3. **Update local `.env`** — change `EMBEDDING_MODEL` from `text-embedding-3-small` to `gemini-embedding-001` (matches Gemini API and `render.yaml`).
4. **Apply `supabase/migrations/005_rls_hardening.sql` to live Supabase** — revokes `public.rls_auto_enable()` from `PUBLIC, anon, authenticated` (clears WARN lints 0028/0029), revokes `anon` on `generated_images`, and hardens `INSERT`/`UPDATE` ownership checks on `generated_images` and `feedback`.
5. **Reconcile `004_generated_images` migration history** in Supabase (currently exists live outside recorded migration history).
6. **Enable leaked password protection** in Supabase Dashboard → Authentication (clears the 3rd `WARN` advisor).
7. **ElevenLabs API key permissions (optional)** — if runtime voice/model/quota inspection is required, re-scope the key to include `user_read`, `models_read`, and `voices_read`.
8. **Run authenticated production E2E & 2-user RLS tests** — after pushing/redeploying, verify Google OAuth callback completion, session restore, streaming chat, Stop/Regenerate/Edit, Tavily search, ElevenLabs STT/TTS, multilingual responses, and cross-user RLS isolation.
9. **Install Flutter SDK (or configure CI)** — run `flutter pub get`, `flutter analyze`, `flutter test`, and build Android APK for `flutter_app/`.
10. **Optional cleanup & hardening:** decide whether to archive/remove the legacy React Native/Expo `mobile/` scaffold; consider gating `/docs`/`/redoc`/`/openapi.json` when `APP_ENV=production`; consider adding `favicon.ico` and `<link rel="icon">` in `frontend/index.html`; consider setting `SUPABASE_JWT_SECRET` for zero-RTT HS256 verification.
