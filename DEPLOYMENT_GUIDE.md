# Z Chatbot — Deployment Guide

> **Snapshot:** Repository `HEAD` `96a16b7` (2026-12-28)  
> **Production Topology:** GitHub Pages (React SPA at `/zbot/`) → Render Free Docker (FastAPI) → Supabase (`ap-southeast-2`, Postgres 17 + `pgvector` + Auth + Storage)  
> **Security Notice:** Zero secrets, API keys, tokens, JWTs, emails, or private user data appear in this guide.

---

## 1. Frontend — GitHub Pages (`.github/workflows/deploy-pages.yml`)

### Build & Base Path
- `frontend/vite.config.ts` sets `base: process.env.VITE_BASE_PATH || '/zbot/'` for `build` and `preview` (`/` for `dev`).
- On every push to `main` (or manual `workflow_dispatch`), `.github/workflows/deploy-pages.yml`:
  1. Checks out the repository and sets up Node.js 22 with npm caching (`frontend/package-lock.json`).
  2. Runs `npm ci` in `frontend/`.
  3. Runs `npm test` (Vitest unit tests).
  4. Runs `npm run build` (`tsc -b && vite build`).
  5. Creates SPA fallback (`cp dist/index.html dist/404.html`) and `touch dist/.nojekyll`.
  6. Uploads and deploys `frontend/dist` via `actions/deploy-pages@v4`.

### Required GitHub Repository Variables (`Settings → Secrets and variables → Actions → Variables`)
Configure as **Variables** (`vars.*`), not Secrets — these are public browser values baked into the static bundle:
- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_ANON_KEY`
- `VITE_API_BASE_URL` (e.g., `https://zbot-backend.onrender.com`)

---

## 2. Backend — Render Docker (`render.yaml` & `backend/Dockerfile`)

### Service Specification
`render.yaml` deploys `zbot-backend` as a Docker web service:
- **Plan:** `free`
- **Root Directory:** `backend`
- **Dockerfile:** `./Dockerfile` (`python:3.13-slim`, runs `uvicorn app.main:app --host 0.0.0.0 --port "${PORT:-8000}" --timeout-keep-alive 65`)
- **Health Check:** `/api/health`
- **CORS:** `https://rethickransam.github.io,http://localhost:5173` (wildcard `*` is refused when `allow_credentials=True`)

> [!IMPORTANT]
> **Manual Redeploy Required (Stale Render Build):**  
> As of 2026-12-28, live `https://zbot-backend.onrender.com` serves a **stale pre-`1bb0038` build** (`f39eceb`-vintage). Routes added in `1bb0038`, `5ead6a5`, and Wave 1/2 (`POST /api/chat`, `POST /api/chat/edit`, `GET /api/voice/voices`, `POST /api/voice/preview`, `/api/memories`, `/api/documents`, `/api/feedback`, `/api/account*`) return `404` live, and `OPTIONS` preflight rejects `X-Request-Id` with `400 Disallowed CORS headers`.  
> **Action:** In the Render Dashboard, open `zbot-backend` → **Manual Deploy → Deploy latest commit** (and confirm auto-deploy is enabled for `main`).

### Render Environment Sync Checklist
Set secret (`sync: false`) keys in Render Dashboard → Environment:
- `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_JWT_SECRET` (optional legacy HS256), `SUPABASE_SERVICE_ROLE_KEY` (optional admin-only)
- `LLM_API_KEY` (Gemini)
- `WEB_SEARCH_API_KEY` (Tavily)
- `ELEVENLABS_API_KEY` (ensure key scopes allow required STT/TTS permissions)

Non-secret defaults in `render.yaml`:
- `LLM_PROVIDER=gemini`, `LLM_DEFAULT_MODEL=gemini-3.5-flash-lite`, `LLM_AVAILABLE_MODELS=gemini-3.5-flash-lite,gemini-flash-lite-latest,gemini-3.5-flash`, `LLM_GEMINI_THINKING_LEVEL=minimal`, `LLM_FIRST_TOKEN_TIMEOUT_SECONDS=5`, `LLM_MAX_RETRIES=3`
- `FEATURE_WEB_SEARCH=true`, `WEB_SEARCH_PROVIDER=tavily`, `FEATURE_VOICE=true`, `FEATURE_FEEDBACK=true`, `FEATURE_EXPORT=true`
- `FEATURE_MEMORY=false`, `FEATURE_DOCUMENTS=false` *(keep disabled until live Supabase migrations & embedding calls are verified)*
- `EMBEDDING_MODEL=gemini-embedding-001`, `EMBEDDING_DIMENSIONS=1536`

> [!WARNING]
> **Render Free Tier Cold Starts (~33.9s):**  
> Live benchmarking (`perf-bench`) measured a **`33,875.09 ms` (~33.9s)** cold wake on `GET /api/health` after Render Free idle spin-down, versus **`318–347 ms`** when warm. The frontend automatically retries transient `502`/`503`/`504` wake responses, and backend SSE streams emit `: keep-alive` comments every 8 seconds. Upgrade to a paid Render instance or add an external uptime ping if instant cold-response latency is required.

---

## 3. Local Stack — Docker Compose (`docker-compose.yml`)

Run both backend and nginx-served frontend locally from repo root:

```bash
cp .env.example .env
# Populate Supabase, LLM, and optional provider keys in .env
docker compose up --build
```

- **Backend:** `http://localhost:8000` (health check `GET /api/health` every 15s).
- **Frontend:** `http://localhost:3000` (built with `npm ci` in `frontend/Dockerfile`, `VITE_BASE_PATH=/`).
- **Security Headers (`frontend/nginx.conf`):**
  - `X-Content-Type-Options: nosniff`
  - `X-Frame-Options: DENY`
  - `Referrer-Policy: strict-origin-when-cross-origin`
  - `Permissions-Policy: microphone=(self), camera=()`

---

## 4. Supabase Database Migrations

Project: `hmesepehxginplyjmejp` (PostgreSQL `17.12.0.002`, `ap-southeast-2`).

1. Apply migrations in numeric order (`001` → `005`):
   - `supabase/migrations/001_initial_schema.sql` — recorded live (`initial_schema`).
   - `supabase/migrations/002_harden_handle_new_user.sql` — recorded live (`harden_handle_new_user`).
   - `supabase/migrations/003_add_profile_avatar.sql` — recorded live (`add_profile_avatar`).
   - `supabase/migrations/004_generated_images.sql` — table exists live *(applied manually outside migration history; out of scope)*.
   - `supabase/migrations/005_rls_hardening.sql` — **additive & idempotent, NOT yet applied to live DB**. Apply via Supabase SQL Editor or CLI (`supabase db push`) to revoke `rls_auto_enable()`, revoke `anon` on `generated_images`, and harden `UPDATE` FK ownership checks on `generated_images` and `feedback`.
2. In **Supabase Dashboard → Authentication → Providers → Email**, enable **Leaked Password Protection** to clear the remaining `WARN` security advisor.
3. Keep `FEATURE_MEMORY=false` and `FEATURE_DOCUMENTS=false` on Render until `EMBEDDING_MODEL=gemini-embedding-001` (`1536`-dim) and live RLS isolation are verified with two authenticated test accounts.

---

## 5. Google OAuth Callback & Redirect URLs

### Supabase Dashboard (`Authentication → URL Configuration`)
Add all applicable client redirect URLs to **Redirect URLs**:
- **Production Web (GitHub Pages):** `https://rethickransam.github.io/zbot/`
- **Local Web Dev:** `http://localhost:5173/` and `http://localhost:3000/`
- **Flutter Android Deep Link:** `io.zbot.chat://login-callback`
- **Expo Mobile Deep Link (legacy scaffold):** `zchatbot://*`

### Google Cloud Console (`OAuth 2.0 Client → Authorized redirect URIs`)
Ensure Supabase's provider callback URI is registered:
```
https://<your-project-ref>.supabase.co/auth/v1/callback
```

*(Note: `frontend/src/lib/supabase.ts` keeps `persistSession: true`, `autoRefreshToken: true`, `detectSessionInUrl: true`. Live OAuth initiation redirects cleanly to Google and returns to `/zbot/`.)*

---

## 6. Post-Deploy Verification Checklist

After triggering the Render manual redeploy:
1. `GET https://zbot-backend.onrender.com/api/health` → `200`, includes `X-Request-Id` header.
2. `GET https://zbot-backend.onrender.com/api/config` → `200`, includes `gemini-flash-lite-latest`, `voice_languages` (15 items), `voice_options` (12 items), and `features.feedback=true`, `features.export=true`.
3. `OPTIONS https://zbot-backend.onrender.com/api/chat/stream` with `Origin: https://rethickransam.github.io` and `Access-Control-Request-Headers: Authorization,Content-Type,X-Request-Id` → `200`.
4. `POST /api/chat`, `POST /api/chat/edit`, `GET /api/voice/voices`, `POST /api/voice/preview` return `401 unauthorized` (not `404`) when unauthenticated.
5. Sign in with a real user account on GitHub Pages and verify chat streaming, stop/regenerate/edit, Tavily citations, feedback, Markdown export, and voice STT/TTS.
6. Confirm Flutter Android builds once the Flutter SDK is installed locally (`flutter pub get`, `flutter analyze`, `flutter test`, `flutter build apk --release --dart-define=...`; see [flutter_app/README.md](flutter_app/README.md)).
