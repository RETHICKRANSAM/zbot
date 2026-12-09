# Z Chatbot

Full-stack AI assistant built with **React + TypeScript + Tailwind CSS** (`frontend/`), **Python FastAPI** (`backend/`), and **Supabase** (Auth, PostgreSQL + `pgvector`, Row Level Security, Storage).

Currently delivered: **Release 1 (Core Chat — Stages 1–6)** with release feature flags ready for R2 and R3.

## Architecture & Security

- **Frontend (`frontend/`)**: Authenticates users via Supabase Auth (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`) and sends Bearer JWTs to `backend/`. Never holds service-role keys, JWT secrets, or LLM API keys.
- **Backend (`backend/`)**: Verifies Supabase JWTs on every protected endpoint, queries Supabase PostgREST using the caller's JWT so PostgreSQL RLS isolates rows per user, enforces per-user & per-IP rate limits, and streams LLM completions with exponential backoff retries on `429` / transient failures.
- **Generated API Docs**: Available at `http://localhost:8000/docs` (Swagger UI) and `http://localhost:8000/redoc`.

## Quick Start

### 1. Set up Supabase Database & Auth

1. Create a Supabase project (or start a local Supabase instance).
2. Run the SQL migrations in `supabase/migrations/` (`001_initial_schema.sql`, `002_harden_handle_new_user.sql`, `003_add_profile_avatar.sql`, `004_generated_images.sql`) in the Supabase **SQL Editor** (or via `supabase db push`). This creates the private `z-generated-images` storage bucket and `generated_images` metadata table with strict RLS.
3. Confirm **Email** sign-in is enabled under **Authentication → Providers → Email**.
4. **Google OAuth setup** (for **Continue with Google**):
   - In Google Cloud Console (**APIs & Services → Credentials → Create OAuth client ID → Web application**):
     - Add **Authorized JavaScript origins**: `http://localhost:5173`, `http://127.0.0.1:5173`, and your production URL.
     - Add **Authorized redirect URI**: `https://<your-project-ref>.supabase.co/auth/v1/callback`
   - In Supabase Dashboard (**Authentication → Providers → Google**):
     - Enable **Google** and paste your Google **Client ID** and **Client Secret** (never put the Client Secret in `.env` or `frontend/`).
   - In Supabase Dashboard (**Authentication → URL Configuration → Redirect URLs**):
     - Add `http://localhost:5173/**`, `http://127.0.0.1:5173/**`, `http://localhost:3000/**`, and your production app URL.

### 2. Configure Environment Variables

Copy `.env.example` to `.env` at the repository root and fill in your credentials:

```bash
cp .env.example .env
```

Required variables:
- `SUPABASE_URL`, `SUPABASE_ANON_KEY` (and `SUPABASE_JWT_SECRET` if using HS256 JWT verification)
- `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`
- `LLM_PROVIDER`, `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_DEFAULT_MODEL`, `LLM_AVAILABLE_MODELS`

> **Switching LLM providers or models (`F5`)**: Update `LLM_PROVIDER`, `LLM_BASE_URL`, `LLM_API_KEY`, and `LLM_AVAILABLE_MODELS` (or configure multiple providers in `LLM_PROVIDERS_JSON`) in `.env` — no code changes required.
>
> **Real-Time Web Search (`F11` via Tavily or Gemini Google Search Grounding)**:
> - **Tavily (recommended for Gemini free tier)**: Set `FEATURE_WEB_SEARCH=true`, `WEB_SEARCH_PROVIDER=tavily`, and `WEB_SEARCH_API_KEY=tvly-...` in `.env`. Z Chatbot automatically searches Tavily for real-time queries, streams live `"Searching the web..."` status and deduplicated clickable citations, and answers greetings or general questions directly without unnecessary searches.
> - **Gemini built-in Google Search Grounding**: Leave `WEB_SEARCH_PROVIDER=` empty with `LLM_PROVIDER=gemini` and `FEATURE_WEB_SEARCH=true` in `.env` (requires a Gemini API plan with Search Grounding quota).
>
> **Gemini Image Generation & Editing**: Set `FEATURE_IMAGE_GENERATION=true` and `IMAGE_MODEL=gemini-2.5-flash-image` in `.env` (requires a Gemini API project with non-zero image model quota/billing enabled in Google AI Studio; private outputs are stored in Supabase bucket `z-generated-images` and accessed via short-lived signed URLs).

### 3. Run with Docker

```bash
docker compose up --build
```

- Frontend: `http://localhost:3000`
- Backend API & Swagger docs: `http://localhost:8000/docs`

### 4. Local Development (without Docker)

**Backend:**

```bash
cd backend
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

**Frontend:**

```bash
cd frontend
npm install
npm run dev
```

Frontend runs at `http://localhost:5173`.

## Running Tests

**Backend tests (`pytest`):**

```bash
cd backend
python -m pytest -v
```

**Frontend tests & build:**

```bash
cd frontend
npm test
npm run build
```

**Live end-to-end R1 acceptance test (requires `.env` and running backend + Supabase):**

```bash
python backend/scripts/verify_r1_live.py
```
