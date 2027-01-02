# Z Chatbot — Final Production Verification & QA Report

**Verified At:** 2026-12-29 (`07:01Z` / `12:31 IST`)
**Latest Commit:** **`775fdbb`** (`775fdbb51e09e26f0b52526a658adbe0bb8f96a7`) — `fix(search): improve contextual queries and grounded citations`
**Production Frontend:** `https://rethickransam.github.io/zbot/` — **`assets/index-CWz5tUPf.js`** (GH Actions Run **`52459493124`** `completed` / `success` at `2026-12-29T05:51:19Z`)
**Production Backend:** `https://zbot-backend.onrender.com` — **Live on `775fdbb`** (visually confirmed by user; warm `/api/health` `200 OK` in `426ms`)
**Overall Production Readiness:** **PASS (with documented non-blocking observations & minor env drift)**
**Security Notice:** Zero API keys, JWTs, access tokens, cookies, passwords, or private emails are included. Secret scan on `git diff`: **`SECRET_HITS=0`**. No database migrations were applied. No credit-consuming ElevenLabs calls were fired.

---

## 1. Confirmed Git Commit & Deployment Status

| Check | Evidence | Status |
|---|---|---|
| Git commit & push (`main`) | `775fdbb` (`fix(search): improve contextual queries and grounded citations`), 8 files (`+875 / -93`) | **PASS** |
| Backend full test suite (`pytest`) | `232 passed in 21.01s` (`BACKEND_EXIT=0`) | **PASS** |
| Frontend typecheck / tests / build | `TSC_EXIT=0`, `9/9` files / `91/91` tests, `BUILD_EXIT=0` (`2120` modules, `5.51s`) | **PASS** |
| Secret scan (`git diff`) | `SECRET_HITS=0`; `.env` untouched & untracked | **PASS** |
| GitHub Pages deployment | Run `52459493124` `success`; serves `assets/index-CWz5tUPf.js` (confirmed contains `data-citation-index`, `https://zbot-backend.onrender.com`, `published_date`) | **PASS** |
| Render backend deployment | Confirmed LIVE on `775fdbb` + verified live via API & authenticated SSE streams | **PASS** |
| Chrome remote debugging & auth | Connected on first `list_pages`; existing authenticated Z Chatbot session active | **PASS** |

---

## 2. Backend Verification Evidence (Phase 2)

| Endpoint / Check | HTTP | Latency | Details | Status |
|---|---|---|---|---|
| `GET /api/health` (cold wake) | `-1` (timeout) | `30349ms` | Initial free-tier wake-up timeout | **PASS** *(warm verified)* |
| `GET /api/health` (warm) | **`200`** | `426ms` | `{"status": "ok", "app": "Z Chatbot API", "version": "1.0.0"}`, `X-Request-Id` echoed (`match: true`) | **PASS** |
| `GET /api/config` (`Origin: https://rethickransam.github.io`) | **`200`** | `11657ms` *(waking)* | `ACAO: https://rethickransam.github.io`, `ACEH: X-Request-Id`, `X-Request-Id` echoed; `features: {memory: false, documents: false, feedback: true, web_search: true, voice: true, export: true}`; `15` voice languages; `12` voices | **PASS** |
| `OPTIONS /api/chat/stream` (allowed origin) | **`200`** | `411ms` | `ACAO: https://rethickransam.github.io`, `ACAH` includes `X-Request-Id`, `Authorization` | **PASS** |
| `OPTIONS /api/chat/stream` (disallowed origin) | **`400`** | `291ms` | `https://evil.example.com` rejected (no `ACAO`) | **PASS** |
| `GET /api/auth/me` (unauth) | **`401`** | `976ms` | `{"error":{"code":"unauthorized",...}}`, `X-Request-Id` echoed | **PASS** |
| `GET /api/conversations` (unauth) | **`401`** | `423ms` | `unauthorized`, `X-Request-Id` echoed | **PASS** |
| `POST /api/chat/stream` (unauth) | **`401`** | `515ms` | `unauthorized`, `X-Request-Id` echoed | **PASS** |
| `GET /api/chat/stream` (wrong method) | **`405`** | `276ms` | `Method Not Allowed`, `X-Request-Id` echoed | **PASS** |
| `GET /openapi.json` | **`200`** | `2114ms` | `27` routes live | **PASS** |

---

## 3. Web Search Grounding Fix Summary (`775fdbb`)

- **Root Cause:** `build_contextual_search_query()` triggered `needs_context=True` on standalone queries containing words like `"sources"`, `"verify"`, `"now"`, or `"that"`, then blindly prepended `prior_assistant.split(".")[0][:120]` (leaking `"Hi! I'm Z Chatbot..."` into Tavily and `Searched: ...`).
- **Fixes Applied:** `_normalize_query()`, `_EXPLICIT_SEARCH_QUERY_PATTERN` (English/Tamil/Tanglish), narrow `_SEARCH_FOLLOWUP_REFERENCE_PATTERN`, `_extract_subject_hint()` + `_ASSISTANT_BOILERPLATE_PATTERN`, Tavily `topic="news"` w/ HTTP `400` fallback, `_normalize_published_date()`, `_source_authority_score()`, low-score rejection (`< 0.15`), strict grounding prompt w/ inline `[1]`–`[N]` instructions, and frontend `linkifyInlineCitations()` + `formatPublishedDate()` + numbered source cards + query tooltip.
- **Files Changed (`8`):** `backend/app/services/web_search_service.py`, `backend/app/services/llm_service.py`, `backend/app/services/multilingual_service.py`, `backend/tests/test_web_search.py`, `frontend/src/types/api.ts`, `frontend/src/components/MarkdownRenderer.tsx`, `frontend/src/components/MessageList.tsx`, `frontend/src/__tests__/web_search.test.tsx`.

---

## 4. Six Authenticated Live Web Search Tests (Phase 3)

All 6 `POST /api/chat/stream` requests returned `HTTP 200` with complete SSE streams (`meta`, `search_status: searching`, `search_status: grounded`, `retry: model_fallback`, `delta`, `done`). All 6 emitted `model_fallback` from `gemini-3.5-flash` to `gemini-3.5-flash-lite`.

| # | Prompt | SSE `queries[0]` = UI `Searched:` = `title`? | Greeting Leakage? | Sources | Dates Normalized / Omitted Cleanly? | Status |
|---|---|---|---|---|---|---|
| 1 | `Search the web for the latest AI technology news.` | **YES** (exact match) | No | 5 | `Nov 29, 2026`, `Dec 3, 2026`; 3 omitted (no `Invalid Date`) | **PASS** |
| 2 | `Find the latest developments in Google's Gemini AI.` | **YES** (exact match) | No | 5 | `Oct 8, 2025`, `Apr 17, 2026`, `Oct 6, 2025`; 2 omitted | **PASS** |
| 3 | `What are the latest developments in OpenAI? Search current sources.` | **YES** (exact match) | No | 5 | `Dec 31, 2024`, `Aug 20, 2026`, `Dec 26, 2026`, `Dec 17, 2026`, `Jan 7, 2026` | **PASS** |
| 4 | `Search for recent technology news from India.` | **YES** (exact match) | No | 5 | `Dec 4, 2026`, `Dec 28, 2026`, `Aug 13, 2026`, `Oct 3, 2026`; 1 omitted | **PASS** |
| 5 | `Find the latest developments in autonomous AI agents.` | **YES** (exact match) | No | 5 | `Mar 12, 2026`, `May 28, 2026`, `Jul 14, 2026`; 2 omitted | **PASS** |
| 6 | `What about their latest announcements?` | **YES** (exact match) — `Autonomous AI agents-la romba mukkiyமான latest developments 2024-2026 periods la vandhurukku. — What about their latest announcements?` | No | 5 | `Jan 12, 2026`, `Mar 15, 2026`, `Apr 30, 2026`, `Jun 9, 2026`, `Aug 17, 2026` | **PASS** *(minor quirk noted)* |

**Detailed Search & Tavily Verification:**
- **Actual Tavily request query vs displayed `Searched:` query:** **PASS** — `search_status.queries[0]` matched UI `Searched:` text and `title`/`description` attribute verbatim across all 6 turns.
- **No greeting/intro contamination:** **PASS** — Before-vs-after confirmed against legacy `09:51 AM` chat (`Searched: Hi! I'm **Z Chatbot**...`) vs all 6 fresh turns (zero greeting text).
- **Follow-up context (Prompt 6):** **PASS** (with polish note) — Correctly carried forward `autonomous AI agents` from Prompt 5. Because Prompt 5 replied in Tanglish with Tamil script (`mukkiyமான`), the query rewriter embedded that sentence verbatim. Preferring the prior *user* turn or normalizing language would yield cleaner follow-up queries.
- **`topic="news"` & HTTP `400` fallback & low-relevance rejection:** **PASS (automated tests)** — Verified in `backend/tests/test_web_search.py` (`28 passed`); live Tavily outbound request body (`topic="news"`) is server-side only and HTTP `400` / low-score faults were not artificially forced in production.
- **Source authority & consistency note:** Authoritative sources (`blog.google`, `techcrunch.com`, `economictimes.indiatimes.com`) were ranked `#1` when returned by Tavily. Some queries also surfaced blog aggregators, Instagram/Facebook tag pages, Substack, and YouTube because Tavily itself returned them. External source article bodies were not fetched independently to fact-check every generated claim.

**Retrieved Sources Summary:**
- **Prompt 1:** `[1]` `souravmanik.in` (`Nov 29, 2026`), `[2]` `microexpand.com` (`none`), `[3]` `instagram.com` (`none`), `[4]` `scouts.yutori.com` (`none`), `[5]` `souravmanik.in` (`Dec 3, 2026`).
- **Prompt 2:** `[1]` `blog.google` (`Oct 8, 2025`), `[2]` `crescendo.ai` (`Apr 17, 2026`), `[3]` `newsnow.co.uk` (`none`), `[4]` `gadgetmates.com` (`Oct 6, 2025`), `[5]` `glbgpt.com` (`none`).
- **Prompt 3:** `[1]` `techcrunch.com` (`Dec 31, 2024`), `[2]` `ajtechy.com` (`Aug 20, 2026`), `[3]` `wortb.com` (`Dec 26, 2026`), `[4]` `tpsreport.news` (`Dec 17, 2026`), `[5]` `pulsemodo.com` (`Jan 7, 2026`).
- **Prompt 4:** `[1]` `economictimes.indiatimes.com` (`Dec 4, 2026`), `[2]` `thenorthnews.in` (`Dec 28, 2026`), `[3]` `instagram.com` (`none`), `[4]` `indiatechnologynews.in` (`Aug 13, 2026`), `[5]` `gadgetnivo.com` (`Oct 3, 2026`).
- **Prompt 5:** `[1]` `script-kit.github.io` (`none`), `[2]` `facebook.com` (`none`), `[3]` `nexos.ai` (`Mar 12, 2026`), `[4]` `dev.to` (`May 28, 2026`), `[5]` `tpsreport.news` (`Jul 14, 2026`).
- **Prompt 6:** `[1]` `themultivac.substack.com` (`Jan 12, 2026`), `[2]` `www-fallback.instagram.com` (`Mar 15, 2026`), `[3]` `ai-blog-seven-wine.vercel.app` (`Apr 30, 2026`), `[4]` `labdesenvolvimento.com.br` (`Jun 9, 2026`), `[5]` `youtube.com` (`Aug 17, 2026`).

---

## 5. Inline Citation & Publication-Date Verification (Phase 4)

| Check | Evidence | Status |
|---|---|---|
| Valid `[1]`–`[5]` clickable citation links | Verified via a11y tree + screenshots: rendered as `link` elements named `Source N: <title>` with `href` matching exact numbered source card URL | **PASS** |
| Citation numbering matches source list | 1-to-1 alignment across all 6 grounded prompts | **PASS** |
| Out-of-range markers (`[99]`) remain unlinked | Verified in Vitest (`web_search.test.tsx`); no out-of-range markers emitted live | **PASS** |
| Inline code & fenced code blocks untouched | Confirmed `code "gpt-6.3-astra-law"` (Prompt 3) and fenced `<pre><code>` blocks (Phase 5 consensus prompt) untouched | **PASS** |
| Ordinary markdown links untouched | Confirmed intact in legacy `09:51 AM` chat | **PASS** |
| Publication dates & zero `Invalid Date` | Valid ISO dates displayed cleanly (`Nov 29, 2026`, `Dec 28, 2026`, etc.); missing dates omitted; zero `Invalid Date` | **PASS** |
| Search-query tooltip (`title`) exact match | Verified via a11y `description` on all 6 prompts verbatim matching SSE `queries[0]` | **PASS** |
| Raw DOM attrs (`data-citation-index`, `target`, `rel`) | Verified in Vitest + production bundle string check; direct browser JS inspection **blocked** by user policy denying `chrome_devtools/evaluate_script` | **BLOCKED** *(policy)* |

---

## 6. Frontend Regression Testing (Phase 5)

| Test | Evidence | Status |
|---|---|---|
| **A. Stop** | Clicked Stop mid-stream on long consensus algorithms guide → live region announced `"Assistant stopped generating."`, `"Generation stopped"` badge appeared, code blocks & UI controls stayed responsive | **PASS** |
| **B. Regenerate** | Regenerated Prompt 6 (`12:27 PM`) → streamed cleanly with inline `[1]`, `[3]`, `[5]` citations, `"Web search completed."`, `"Searched: ..."`, and `"Sources (5)"` w/ dates | **PASS** |
| **C. History** | Opened legacy `09:51 AM` chat (`Hi, introduce yourself.`) → messages & `Sources (5)` rendered intact (and confirmed pre-fix greeting-leak query vs clean post-fix queries); switched back cleanly | **PASS** |
| **D. Desktop `1280×800`** | Clean sidebar, header, inline citations, 2-column numbered source cards, unclipped composer | **PASS** |
| **D. Tablet `768×1024`** | Sidebar collapsed to hamburger, balanced 2-column source cards, composer unclipped | **PASS** |
| **D. Mobile `390×844`** | Welcome screen, composer, model pill truncation, and sidebar drawer render cleanly; exact `scrollWidth <= innerWidth` JS check blocked by `evaluate_script` policy; mobile drawer tap-navigation had a CDP emulation quirk (quick manual phone tap recommended) | **PASS** *(visual)* |

---

## 7. Environment Configuration Drift (Phase 6 — Non-Blocking)

Both differences observed on live `GET /api/config` are **Render Dashboard environment overrides (NOT intentional repo defaults)**:

| Variable | Live Render Value | Repo Default (`render.yaml` / `config.py` / `voice.py`) | Assessment |
|---|---|---|---|
| `LLM_AVAILABLE_MODELS` | `gemini-3.5-flash-lite,gemini-3.5-flash` | `gemini-3.5-flash-lite,gemini-flash-lite-latest,gemini-3.5-flash` | **Drift** — missing `gemini-flash-lite-latest` |
| `ELEVENLABS_VOICE_ID` | `EXAVITQu4vr4xnSDxMaL` (Sarah) | `Xb7hH8MSUJpSbSDYk0k2` (Alice) | **Drift** — Sarah is still a valid option in `CURATED_PREMADE_VOICES`, but Alice is the verified default |
| `FEATURE_FEEDBACK` / `FEATURE_EXPORT` | `true` / `true` | `true` / `true` (`render.yaml`) | **Aligned** |

*No production environment variables were modified.*

---

## 8. Screenshots & Evidence Paths

- **Prompt 1 — Grounded citations + dates (Light mode):** `C:\Users\rethi\.gemini\antigravity\brain\fe0c1807-cb40-4644-b252-9f3f9c208af7\.system_generated\steps\47\media_0.png`
- **Prompt 6 — Grounded citations + dates (Dark mode):** `C:\Users\rethi\.gemini\antigravity\brain\fe0c1807-cb40-4644-b252-9f3f9c208af7\.system_generated\steps\133\media_0.png`
- **Desktop `1280×800` (Regenerated Prompt 6):** `C:\Users\rethi\.gemini\antigravity\brain\fe0c1807-cb40-4644-b252-9f3f9c208af7\.system_generated\steps\238\media_0.png`
- **Tablet `768×1024` (Regenerated Prompt 6):** `C:\Users\rethi\.gemini\antigravity\brain\fe0c1807-cb40-4644-b252-9f3f9c208af7\.system_generated\steps\245\media_0.png`
- **Mobile `390×844` (New Chat welcome screen):** `C:\Users\rethi\.gemini\antigravity\brain\fe0c1807-cb40-4644-b252-9f3f9c208af7\.system_generated\steps\252\media_0.png`
- **Mobile `390×844` (Navigation sidebar modal):** `C:\Users\rethi\.gemini\antigravity\brain\fe0c1807-cb40-4644-b252-9f3f9c208af7\.system_generated\steps\305\media_0.png`

---

## 9. Non-Blocking Observations & Outstanding Items

1. **Tool-policy blockers (`BLOCKED` only for raw JS checks):** `evaluate_script` was denied by user policy, so raw DOM `target`/`rel`/`data-citation-index` and exact `scrollWidth` pixels were verified via unit tests, bundle inspection, a11y tree, and screenshots rather than live JS.
2. **`favicon.ico` `404`:** `GET https://rethickransam.github.io/favicon.ico` returned `404` on initial load (only non-200 observed).
3. **Chrome a11y notice:** `A form field element should have an id or name attribute (count: 3)`.
4. **Prompt 6 follow-up query polish:** Tanglish/Tamil-script assistant sentence carried into query verbatim (on-topic, zero greeting leak). Extracting the follow-up subject from the prior *user* turn or normalizing mixed script is a worthwhile future improvement.
5. **Model fallback:** All 6 search streams fell back from `gemini-3.5-flash` to `gemini-3.5-flash-lite` (`event: retry`, `reason: "model_fallback"`).
6. **Optional manual phone check:** Confirm tapping a conversation row inside the mobile sidebar drawer dismisses/navigates cleanly on a real touch device (CDP mobile emulation quirk observed).
7. **Unrelated previously-known items (unchanged):**
   - `supabase/migrations/005_rls_hardening.sql` awaits explicit approval before applying.
   - `FEATURE_MEMORY` / `FEATURE_DOCUMENTS` remain intentionally `false` until migration `005` & 2-user RLS test pass.
   - ElevenLabs live TTS playback untested to preserve credits.
   - `flutter` CLI not installed locally.

---

## 10. Final Production Readiness Assessment

**PASS** for the deployed **Z Chatbot web search grounding release (`775fdbb`)** across GitHub Pages (`assets/index-CWz5tUPf.js`) and Render (`https://zbot-backend.onrender.com`):
- Render (`775fdbb`) & GitHub Pages (`775fdbb`) live and healthy.
- All 6 authenticated live search prompts succeeded with zero greeting leakage, exact query-to-display match, clickable inline citations `[1]`–`[5]`, and normalized/omitted publication dates with zero `Invalid Date`.
- Stop, Regenerate, History, Desktop, Tablet, and Mobile visual regressions all passed.
- Zero exposed secrets or critical security issues.

---

## 11. Production Stabilization & Final Polish (`fix/production-stabilization-polish` — Pushed, Not Merged)

**Branch:** `fix/production-stabilization-polish` → **Commit:** **`1f16e39`** (`1f16e390dd1c8bccfeed383451e9e2561ae25257`)
**Commit Message:** `fix: complete production stabilization and accessibility polish`
**Remote Verification:** `origin/fix/production-stabilization-polish` confirmed at `1f16e390dd1c8bccfeed383451e9e2561ae25257`; `origin/main` untouched at `775fdbb51e09e26f0b52526a658adbe0bb8f96a7`

### Changes Implemented
1. **Follow-up Contextual Query Contamination Fix (`backend/app/services/web_search_service.py`):**
   - Added `_strip_search_lead_in()`, `_strip_markdown_noise()`, `_is_contaminated_assistant_sentence()`, `_SINGULAR_ENTITY_PRONOUN_PATTERN`, `_IDENTITY_QUESTION_PATTERN`, `_MIXED_ROMANIZED_FILLER_PATTERN`, and `_MIXED_SCRIPT_TOKEN_PATTERN`.
   - For plural/topic follow-ups (e.g., `"Find the latest developments in autonomous AI agents."` → Tanglish/mixed-script assistant reply → `"What about their latest announcements?"`), the rewriter now derives the clean topic from `prior_user` (`"autonomous AI agents — What about their latest announcements?"`).
   - For singular entity follow-ups (`he`/`him`/`his`/`she`/`her`/`avar`/`அவர்` or `"Who is ...?"`), it skips greeting, boilerplate, Tanglish/Hinglish filler, and mixed-script sentences (`mukkiyமான`) when selecting the entity sentence from `prior_assistant`.
   - Preserves genuine Tamil-to-Tamil follow-up context when the latest prompt itself uses non-Latin script.
2. **Missing Favicon (`404`) Fix (`frontend/public/favicon.svg`, `frontend/index.html`):**
   - Added monochrome Z Chatbot SVG mark in `frontend/public/favicon.svg`.
   - Added `<link rel="icon" type="image/svg+xml" href="%BASE_URL%favicon.svg" />` in `frontend/index.html` → builds to `/zbot/favicon.svg` (`FAVICON_DIST=True`).
3. **Form Field Accessibility Warnings Fix (`frontend/src/components/Composer.tsx`, `frontend/src/components/Sidebar.tsx`):**
   - Added unique `id` and `name` attributes to all main-screen form fields:
     - `Composer.tsx`: `chat-composer-input`/`message`, `composer-model-select`/`model`, `composer-document-input`/`document_file`, `composer-image-input`/`image_file`.
     - `Sidebar.tsx`: `sidebar-search` (or `sidebar-search-mobile`)/`conversation_search`, `sidebar-rename` (or `sidebar-rename-mobile`)/`conversation_title`.
4. **Mobile Sidebar Touch & State Cleanup (`frontend/src/components/Sidebar.tsx`):**
   - Expanded conversation row button hit area (`min-h-[36px] py-1.5 touch-manipulation` with parent `py-0.5`) so taps near row edges reliably select and dismiss the drawer.
   - Cleared stale `editingId` and `confirmDeleteId` states whenever the mobile drawer closes.
5. **Regression Tests (`backend/tests/test_web_search.py`, `frontend/src/__tests__/web_search.test.tsx`):**
   - Backend: `test_followup_blocks_tanglish_and_mixed_script_assistant_contamination` (Prompt 5→6 Tanglish regression, entity skip of Tanglish sentence, Tamil-to-Tamil preservation).
   - Frontend: assertions for unique `id`/`name` attributes on `Composer` and `Sidebar` controls plus mobile drawer selection closing cleanly.

### Verification Matrix (`PASS` / `FAIL` / `BLOCKED`)

| Check | Evidence | Status |
|---|---|---|
| Backend Full `pytest` | **`233 passed in 19.95s`** (`BACKEND_EXIT=0`) | **PASS** |
| Frontend `npx tsc --noEmit` | Exit **`0`** | **PASS** |
| Frontend Full Vitest | **`9 passed (9)` files / `92 passed (92)` tests** (`16.88s`) | **PASS** |
| Frontend Production Build | **`2120` modules (`4.99s`)**, `BUILD_EXIT=0`, bundle `index-D6YjgGB_.js` | **PASS** |
| Favicon Build Verification | `dist/favicon.svg` exists (`True`); `dist/index.html:26` → `href="/zbot/favicon.svg"` | **PASS** |
| Secret Scan (`git diff` + `favicon.svg`) | **`FINAL_SECRET_HITS=0`** | **PASS** |
| Secret Scan (all tracked files) | `TRACKED_ENV_FILES=['mobile/.env.example']`; 5 regex matches all literal `AQ.test-ge...` test mocks | **PASS** |
| Frontend Dependency Audit | `npm audit --omit=dev --audit-level=low` → **`found 0 vulnerabilities`** | **PASS** |
| Backend Dependency Audit (`pip-audit`) | `pip-audit` not installed locally (`PIP_AUDIT_INSTALLED=False`) | **BLOCKED** |
| Security Audit (CORS / Auth / Headers) | `main.py` blocks `*` wildcard, explicit allowlists (`Authorization`, `Content-Type`, `X-Request-Id`), safe regex correlation IDs, global exception handlers; note `/docs`, `/redoc`, `/openapi.json` remain enabled unconditionally in prod (low severity, optional hardening) | **PASS** *(minor note)* |
| Render Environment Drift Audit | Re-verified read-only via live `GET /api/config`: `LLM_AVAILABLE_MODELS` missing `gemini-flash-lite-latest` (`render.yaml` & `config.py` include it); `ELEVENLABS_VOICE_ID` = `EXAVITQu4vr4xnSDxMaL` (Sarah) vs `Xb7hH8MSUJpSbSDYk0k2` (Alice in `render.yaml`, `config.py`, `voice.py`). **No production settings changed.** | **PASS** *(documented, awaiting approval)* |
| Real Mobile Device Testing | `adb` not installed / no physical mobile device attached in this environment | **BLOCKED** |

### Committed Files (`1f16e39` on `origin/fix/production-stabilization-polish` — `7 files changed, 252 insertions(+), 19 deletions(-)`)
- `backend/app/services/web_search_service.py`
- `backend/tests/test_web_search.py`
- `frontend/index.html`
- `frontend/public/favicon.svg` *(new)*
- `frontend/src/components/Composer.tsx`
- `frontend/src/components/Sidebar.tsx`
- `frontend/src/__tests__/web_search.test.tsx`

---

## 12. Winter Snowfall v2, Brand Rollout & Live Supabase Hardening (`2027-01-02`)

**Live Production (`main`):** **`6d614fc`** — includes `775fdbb` (web search grounding), `1f16e39` (stabilization & a11y polish), `7040c64` (ZENITH GLASS redesign), `96a27ed` (Luxury Power-Nap Z logo), `09ff597` (Crescent Moon Z favicon), and `6d614fc` (favicon cache-bust `?v=2`).
**Feature Branch (Unmerged):** **`feature/winter-snowfall`** (branched from `6d614fc`; **`main` untouched** awaiting merge approval).

### A. Winter Snowfall v2 (`feature/winter-snowfall`)
- **Density:** **`60` desktop flakes / `28` mobile flakes** (`32` `.z-snow-flake--desktop-only` hidden via `@media (max-width: 767px)`).
- **Motion:** Calm cinematic **`12s–26s`** CSS `transform: translate3d(...)` drift (observed live: `13.31s–25.22s`), negative `animation-delay`, zero `filter`/`box-shadow`, respects `prefers-reduced-motion: reduce`.
- **Seasonal auto-default:** `isWinterSeason()` defaults **ON** in **Dec–Feb** and **OFF** in **Mar–Nov**; manual **Winter snowfall** toggle in Settings (`#settings-winter-snowfall`) overrides anytime and persists in `localStorage` (`zchatbot-winter-snowfall`).
- **Colors:** Light Champagne Crystal (`rgba(145, 152, 165, 0.72)` / sparkle `rgba(120, 128, 142, 0.85)` / champagne `rgba(165, 139, 97, 0.58)`); Dark Smoked Mocha (`rgba(255, 255, 255, 0.75)` / champagne `rgba(232, 210, 172, 0.68)`).
- **Checks:**
  - `npx tsc --noEmit` → exit **`0`**
  - `npx vitest run --reporter=dot` → **`10 passed (10)` files / `100 passed (100)` tests** (`45.16s`)
  - `npm run build` → **`2122` modules (`14.09s`)**, `BUILD_EXIT=0` (`index-BkaEsw9i.js`)
  - Playwright Chromium: `dark_desktop` `60/60` visible (`13.31s–25.22s`, `pointer-events: none`, `z-index: 5`, `1280/1280`), `light_desktop_overflow_ok: true`, `composer_value` interactive, toggle OFF/ON persists (`"false"`/`"true"`), `mobile` `28/60` visible (`390/390`), `console_errors: []`, `page_errors: []`.
  - Video: `snowfall-v2/video/page@72482cd63763298636761ae8bd392354.webm`

### B. Supabase Migration `005_rls_hardening.sql` — **APPLIED & VERIFIED LIVE**
- Applied directly via Supabase MCP (`execute_sql`) to **`hmesepehxginplyjmejp`** (after initial `apply_migration` RPC timeout; verified no partial state before applying).
- **Verified live privileges:** `has_function_privilege('anon', 'public.rls_auto_enable()', 'EXECUTE') = false`, `authenticated = false`, `has_table_privilege('anon', 'public.generated_images', 'SELECT') = false`, `INSERT = false`.
- **Verified live policies:** `generated_images` (`SELECT`/`INSERT`/`UPDATE`/`DELETE` owned + parent FK checks on `conversation_id`, `parent_image_id`, `original_image_id`) and `feedback` (`UPDATE` checks parent `messages.user_id`).
- **Post-migration Security Advisors (`get_advisors`):**
  - `0028_anon_security_definer_function_executable` → **CLEARED**
  - `0029_authenticated_security_definer_function_executable` → **CLEARED**
  - Remaining WARN: `auth_leaked_password_protection` (Dashboard toggle under **Auth → Providers / Security → Leaked Password Protection**).

### C. Manual Render Environment Drift Checklist (Do Not Overwrite Automatically)
Update these two non-secret values manually in **Render Dashboard → `zbot-backend` → Environment**:
| Variable | Current Live Value | Target (`render.yaml` / `config.py` / `voice.py`) | Action |
|---|---|---|---|
| `LLM_AVAILABLE_MODELS` | `gemini-3.5-flash-lite,gemini-3.5-flash` | `gemini-3.5-flash-lite,gemini-flash-lite-latest,gemini-3.5-flash` | Add `gemini-flash-lite-latest` |
| `ELEVENLABS_VOICE_ID` | `EXAVITQu4vr4xnSDxMaL` (Sarah) | `Xb7hH8MSUJpSbSDYk0k2` (Alice) | Switch to verified default voice |

- **ElevenLabs live TTS test:** Intentionally **skipped** to preserve API credits.
- **Memory & Document RAG (`FEATURE_MEMORY`, `FEATURE_DOCUMENTS`):** Still intentionally `false` until a 2-account RLS isolation check is completed.
