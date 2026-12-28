# Z Chatbot

Full-stack AI assistant built with **React 19 + TypeScript + Tailwind CSS v4** (`frontend/`), **Python FastAPI + `google-genai`** (`backend/`), **Supabase** (Auth, PostgreSQL + `pgvector`, Row Level Security, Storage), and a standalone **Flutter Android** scaffold (`flutter_app/`).

**Current status (HEAD `96a16b7`):** **Phases 1–13 implemented and tested locally + Phase 14 Flutter Android scaffold complete.** Push `main` and redeploy Render to publish Waves 1–3 to production (see [FEATURE_STATUS.md](FEATURE_STATUS.md)).

## Highlights

- **Obsidian Monochrome Glass & Pearl-White Themes** — Dark/light/system with anti-FOUC initialization, `prefers-reduced-motion` support, and safe Markdown rendering (`rehype-sanitize` before `rehype-highlight`).
- **Real-Time Streaming Chat** — SSE streaming via Gemini (`ThinkingLevel.MINIMAL`), Stop generation, Regenerate, in-place Edit & Resubmit (`POST /api/chat/edit`), `client_message_id` idempotency, and partial-response recovery.
- **Conversations & UX** — CRUD, auto-titling, inline rename/delete, debounced search, pagination (`limit`/`offset` + `Load more`), pure Markdown export, and global shortcuts (`Ctrl/Cmd+K`, `Alt+N`, `Ctrl/Cmd+,`, `Esc`).
- **15-Language Multilingual Support** — `auto`, English, Tamil, Tanglish, Hindi, Telugu, Malayalam, Kannada, Bengali, Marathi, Gujarati, Punjabi, Odia, Assamese, and Urdu (with script disambiguation & spoken guidance).
- **Web Search (Tavily)** — Toggle lives in **Settings only**; streaming progress, deduplicated citations, 6s timeout, quota handling, and untrusted `<web_search_results>` prompt framing.
- **Voice Input & Output** — `MediaRecorder` + ElevenLabs `scribe_v2` STT, Web Speech API 15-language fallback, `eleven_flash_v2_5` progressive TTS with speed/stability/style controls, auto-speak (new replies only), and 15-language voice preview catalog.
- **Memory & Document RAG (feature-flagged)** — Gemini `gemini-embedding-001` (`output_dimensionality=1536` + explicit L2 normalization), `pypdf` + UTF-8 extraction, private `user-documents` bucket, `MemoriesModal`/`DocumentsModal`, SSE `document_citations`, and untrusted-data framing (`feature_memory` & `feature_documents` default `false`).
- **Feedback, Account & Privacy** — Thumbs up/down feedback (`POST/GET /api/feedback`), account export (`GET /api/account/export` JSON/Markdown), caller-JWT FK-ordered account cleanup (`DELETE /api/account`), and Settings Account/Privacy controls.

## Quick Start

### 1. Supabase Database & Auth

Run the SQL migrations in `supabase/migrations/` in order: `001_initial_schema.sql`, `002_harden_handle_new_user.sql`, `003_add_profile_avatar.sql`, `004_generated_images.sql`, and `005_rls_hardening.sql` (additive RLS & function hardening — **pending live application**). Enable **Email** and (optionally) **Google OAuth** under **Authentication → Providers**, and configure redirect URLs (`http://localhost:5173/**` and your production URL).

### 2. Environment Variables

```bash
cp .env.example .env
```

Set your values in `.env` (never commit `.env` or place provider keys in `frontend/`):
- **Supabase:** `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (optional: `SUPABASE_JWT_SECRET`)
- **LLM & Embeddings:** `LLM_PROVIDER`, `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_DEFAULT_MODEL`, `LLM_AVAILABLE_MODELS`, `EMBEDDING_MODEL=gemini-embedding-001`, `EMBEDDING_DIMENSIONS=1536`
- **Search & Voice (optional):** `FEATURE_WEB_SEARCH`, `WEB_SEARCH_PROVIDER=tavily`, `WEB_SEARCH_API_KEY`, `FEATURE_VOICE`, `ELEVENLABS_API_KEY`
- **Feature Flags:** `FEATURE_FEEDBACK=true`, `FEATURE_EXPORT=true`, `FEATURE_MEMORY=false`, `FEATURE_DOCUMENTS=false`

### 3. Run Locally or with Docker

**Docker Compose:**

```bash
docker compose up --build
```

- Frontend: `http://localhost:3000` (with `nginx` security headers & `npm ci`)
- Backend API & Swagger docs: `http://localhost:8000/docs`

**Local Development:**

```bash
# Backend
cd backend
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000

# Frontend
cd frontend
npm ci
npm run dev
```

Frontend runs at `http://localhost:5173`.

**Flutter Android Scaffold (`flutter_app/`):**

```bash
cd flutter_app
flutter pub get
flutter run \
  --dart-define=API_BASE_URL=https://your-backend.example.com \
  --dart-define=SUPABASE_URL=https://your-project.supabase.co \
  --dart-define=SUPABASE_ANON_KEY=your-anon-key
```

*(Note: Flutter SDK is not installed in the local audit environment; legacy React Native/Expo scaffold remains untouched in `mobile/`.)*

## Running Tests & Verification

Latest local results at HEAD `96a16b7` (details in [TEST_REPORT.md](TEST_REPORT.md)):

```bash
# Backend (mocked): 225 passed in 34.18s
cd backend && python -m pytest -q

# Frontend: tsc exit 0 | vitest 9/9 files (90/90 passed) in 26.36s | vite build 2120 modules in 9.81s
cd frontend && npx tsc --noEmit && npx vitest run && npm run build
```

## Security & Deployment Summary

- **Security controls:** Backend-only secrets (`SecretStr`), 3-tier JWT verification, RLS on all 8 public tables + caller-JWT PostgREST, untrusted-data framing (Tavily/Memory/RAG), `rehype-sanitize` before `rehype-highlight`, CORS `*` guard, bounded rate-limit pruning + rightmost valid `X-Forwarded-For`, `nginx` security headers, `npm ci` in `Dockerfile`, safe OAuth redirects, file ext/MIME/magic/size validation, and stack-trace-free JSON errors.
- **Deployment status:**
  - **GitHub Pages (`https://rethickransam.github.io/zbot/`):** Live (`10/10` HTTP `200`, Google OAuth initiation `302`). Needs push of `main` to publish Waves 1–3.
  - **Render (`https://zbot-backend.onrender.com`):** **Stale pre-`1bb0038` build** (`404` on `/api/chat`, `/api/voice/voices`, `/api/voice/preview`; missing `X-Request-Id`). Redeploy after pushing `main`.
  - **Supabase:** Apply `005_rls_hardening.sql`, reconcile `004_generated_images` migration history, and enable leaked password protection.

## Documentation Index (11 Docs)

| Document | Description |
|---|---|
| [README.md](README.md) | Project overview, quick start, tests, security & deployment summary |
| [FEATURE_STATUS.md](FEATURE_STATUS.md) | Phase 1–14 completion matrix, blocked items, and manual actions |
| [TEST_REPORT.md](TEST_REPORT.md) | Mocked tests, live provider probes, deployment probes, and unrun checks |
| [SECURITY_REPORT.md](SECURITY_REPORT.md) | Implemented security controls, RLS audit, and remaining risks |
| [PERFORMANCE_REPORT.md](PERFORMANCE_REPORT.md) | Gemini TTFT, embedding norm, Tavily, Supabase, Render, and bundle benchmarks |
| [PROJECT_AUDIT.md](PROJECT_AUDIT.md) | Phase 1 baseline architecture, integration, and gap audit |
| [LIVE_VERIFICATION_REPORT.md](LIVE_VERIFICATION_REPORT.md) | Phase 1 live deployment & browser verification report |
| [GEMINI_ERROR_DIAGNOSIS.md](GEMINI_ERROR_DIAGNOSIS.md) | Root-cause analysis & retry/thinking/timeout fixes for Gemini errors |
| [docs/architecture.md](docs/architecture.md) | System architecture reference |
| [New folder/prd.md](New%20folder/prd.md) | Original product requirements document (PRD) |
| [flutter_app/README.md](flutter_app/README.md) | Standalone Flutter Android client setup & architecture guide |
