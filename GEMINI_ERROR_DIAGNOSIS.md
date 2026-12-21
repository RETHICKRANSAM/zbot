# Z Chatbot — Gemini API Error Diagnosis & Repair Report

## 1. Executive Summary & Actual Root Cause

The deployed Z Chatbot surfaced the user-facing error:

> `"The Gemini AI service is temporarily experiencing high load. Please try again shortly."`

Live diagnostics across the deployed Render backend (`https://zbot-backend.onrender.com`), local backend `.env`, and the configured Google AI Studio API project proved **three combined root causes**:

1. **Upstream Overload / Stalls on `gemini-3.5-flash` (and intermittent spikes on `gemini-3.5-flash-lite`):**
   - Repeated live streaming probes against the configured Google AI Studio API key (`AQ.A...`, 53 chars) showed `gemini-3.5-flash` failing with **HTTP `503 UNAVAILABLE`** (`"This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later."`) and **`ReadTimeout`** after `>15.0s`.
   - `gemini-3.5-flash-lite` succeeded on metadata and streaming (`TTFT = 0.84s–5.59s`), though it also experienced occasional transient `503 UNAVAILABLE` spikes and `10s–28s` slow generations under upstream load.
   - `classify_gemini_api_error()` in `backend/app/services/llm_service.py` maps HTTP `502`/`503`/`504` (`UNAVAILABLE` / `DEADLINE_EXCEEDED`) directly to `"The Gemini AI service is temporarily experiencing high load. Please try again shortly."`.
2. **Stale Deployment on Render (`https://zbot-backend.onrender.com`):**
   - Probing `/api/config` (`HTTP 200` in `7523 ms`) and `/api/health` (`TimeoutError` at `25697 ms` during free-tier cold start) showed Render was still serving an older commit (`f39eceb` vintage — still exposing `gemini-2.5-flash-image` and only `["gemini-3.5-flash-lite", "gemini-3.5-flash"]`), **without** local fixes for fast fallback, `thinking_level=off`, `10s` first-token deadlines, or `: keep-alive` SSE heartbeats.
3. **Code-Level Error Handling & Observability Gaps Found in Audit:**
   - **HTTP `408` Request Timeout misclassified:** `408` fell through to the default fallback (`should_retry=False`) and then mapped `400 if info.http_code < 500` -> HTTP `400` (`llm_request_error`) instead of a retryable `408` -> `504 llm_timeout`.
   - **HTTP `500` / `404` / `400` / `408` granularity & structured logs:** Missing correlation ID middleware (`X-Request-Id`), `duration_ms`, `retry_count`, exception type, and upstream request ID headers in failure logs.
   - **Backoff & retry budget:** Deterministic exponential backoff lacked jitter; `.env` & `render.yaml` had `LLM_MAX_RETRIES=5` (excessive wait for interactive chat). Meanwhile, `google-genai` had `HttpRetryOptions(attempts=1)` to prevent duplicate retry layers, which needed clear preservation alongside jittered bounded retries (`LLM_MAX_RETRIES=3`) and ensuring `_pick_fast_fallback_model()` never auto-replaces the active default model (`gemini-3.5-flash-lite`).

---

## 2. Evidence from Live Probes & Server Logs

### Live Deployment & API Probes (Redacted — Zero Secrets)
- **Installed SDK:** `google-genai==3.7.0` (`v1beta`, `HttpRetryOptions(attempts=1)`)
- **Model Metadata Verified on Project (`client.models.get`):**
  - `gemini-3.5-flash-lite`: `supported_actions=['generateContent', 'countTokens', 'createCachedContent', 'batchGenerateContent']`, `thinking=True`, `input_token_limit=1048576`, `output_token_limit=65536`
  - `gemini-flash-lite-latest`: same capabilities verified
  - `gemini-3.5-flash`: same metadata, failing live probes with `503 UNAVAILABLE` / `ReadTimeout`
- **Live Render Endpoint Check (`2026-12-21T13:56:38Z`):**
  - `GET https://zbot-backend.onrender.com/api/health` -> `TimeoutError: The read operation timed out` (`25697 ms`, cold start)
  - `GET https://zbot-backend.onrender.com/api/config` -> `HTTP 200` (`7523 ms`, `x-render-origin-server: uvicorn`, stale model/image list)
- **Live Direct Gemini Streaming Probes (`diagnose_gemini.py`):**
  - `gemini-3.5-flash-lite`: `PASS TTFT=5589.7ms Total=5591.6ms chunks=2`
  - `gemini-3.5-flash`: `EXC after 15019.1ms | type=ReadTimeout | msg=The read operation timed out`
- **Structured Failure Log Format Captured in Tests:**
  ```text
  WARNING [zchatbot.llm] Gemini API error: correlation_id=4cf924fe5acf42f1 upstream_request_id=- model=gemini-3.5-flash-lite exc_type=APIError http_code=408 api_status=REQUEST_TIMEOUT category=request_timeout duration_ms=0.6 retry_count=0/2 search_tool=False detail=Request timeout
  ```

---

## 3. Failed Endpoints & Models

- **Failed Deployed Paths:**
  - `POST https://zbot-backend.onrender.com/api/chat/stream` (and `GET /api/health` during free-tier sleep)
  - Especially affected user sessions configured with **`gemini-3.5-flash`**, or when **`gemini-3.5-flash-lite`** hit transient `503` spikes before today's fixes were deployed.
- **Working Baseline Model on Current Project:**
  - **`gemini-3.5-flash-lite`** (with `LLM_GEMINI_THINKING_LEVEL=off`, generating `0.84s–5.59s` TTFT normally and recovering cleanly via SSE keep-alives / bounded retry on latency spikes).

---

## 4. Fixes Implemented

1. **Complete HTTP Error Classification & Observability (`backend/app/middleware/errors.py`, `backend/app/main.py`, `backend/app/services/llm_service.py`):**
   - Added request correlation ID ContextVar + `X-Request-Id` HTTP middleware (validated incoming IDs or generated 16-char hex IDs, exposed in CORS and `X-Request-Id` response headers).
   - Updated `classify_gemini_api_error()` to explicitly classify and distinguish:
     - `400` (`bad_request` / `unsupported_model`, `should_retry=False`)
     - `401` (`auth_error`, `should_retry=False`)
     - `403` (`permission_error` / `billing_restricted`, `should_retry=False`)
     - `404` (`unsupported_model` — *"The selected Gemini model or endpoint was not found."*, `should_retry=False`)
     - `408` (`request_timeout`, `should_retry=True`, exhausted -> HTTP `504` `llm_timeout`)
     - `429` (hard quota -> `quota_exhausted`, `should_retry=False`; burst rate limit -> `rate_limited`, `should_retry=True`)
     - `500` (`transient_unavailable` internal error, `should_retry=True`)
     - `502`/`503`/`504` (`transient_unavailable` load/gateway/deadline error, `should_retry=True`)
   - Logged `correlation_id`, `upstream_request_id`, `model`, `exc_type`, `http_code`, `api_status`, `category`, `duration_ms`, `retry_count`, `search_tool`, and sanitized error detail on every failure without logging API keys or user prompts.
2. **Bounded Exponential Backoff with Jitter & Single Retry Layer (`backend/app/services/llm_service.py`, `.env`, `.env.example`, `render.yaml`):**
   - Preserved `HttpRetryOptions(attempts=1)` on the SDK client so inner SDK retries cannot multiply app-level attempts.
   - Added `_compute_backoff_with_jitter()` (equal jitter within `[0.5 * cap, cap]`, capped at `3.0s`) and applied it to Gemini native and OpenAI-compatible transient retries (`408`/`429`/`500`/`502`/`503`/`504`/network timeouts).
   - Lowered interactive `LLM_MAX_RETRIES` from `5` to `3`.
   - Restricted `_pick_fast_fallback_model()` so it never automatically replaces the active default model (`gemini-3.5-flash-lite`), only failing over when a slower secondary model (`gemini-3.5-flash`) stalls or is overloaded.
   - Omitted deprecated `temperature` for Gemini `3.5+`, `4*`, and `helium` models; ensured failed/partial streams close iterators cleanly and persist `status="error"` with partial content rather than `"completed"`.
3. **Regression & Integration Tests (`backend/tests/test_gemini_error_handling.py`):**
   - Added dedicated unit & FastAPI integration coverage for all 10 Phase 6 scenarios (classification matrix `400/401/403/404/408/429/500/502/503/504`, jitter bounds, normal/streaming/short/long/Tamil/Tanglish prompts, invalid model `404`, missing/invalid auth `503`/`502`, simulated `408` retry & `504` exhaustion, partial-stream `503` persistence without duplicate messages, and Stop cancellation during retry backoff).

---

## 5. Tests Executed & Results (Before vs After)

### Before Fixes
- `gemini-3.5-flash` timed out (`ReadTimeout` at `15019.1 ms`) and hit `503 UNAVAILABLE` spikes; deployed Render backend still ran old commit (`f39eceb` config); HTTP `408` fell through as non-retryable `400 llm_request_error`; retries had no jitter; logs lacked correlation IDs, duration, and retry count.

### After Fixes (Post-Final-Edit Verification)
1. **Backend Test Suite (`python -m pytest -q` inside `backend/`):**
   - **Result:** **`120 passed in 27.66s`** (`0` failures, `0` skipped — includes mocked HTTP/Gemini SDK transports for fault injection).
2. **Phase 6 Live Gemini API Verification (`phase6_live_checks.py` against `.env` `LLM_API_KEY`, `gemini-3.5-flash-lite`, `thinking_level=off`, `Postgrest`/in-memory DB mock):**
   - `1_normal` (`POST /api/chat`): `HTTP 200`, `elapsed=12000.1ms`, `status=completed`, `chars=185`, `req_id=d55afd9b0ffc4d63`
   - `2_stream_short` (`POST /api/chat/stream`): `HTTP 200`, `elapsed=1172.3ms`, `deltas=2`, `done_status=completed`, `req_id=107f0776259944e6`
   - `3_stream_long` (`POST /api/chat/stream`): `HTTP 200`, `elapsed=4280.8ms`, `deltas=4`, `done_status=completed`, `req_id=049553349b3d41b6`
   - `4_stream_tamil` (`POST /api/chat/stream`): `HTTP 200`, `elapsed=28429.0ms`, `deltas=4`, `done_status=completed`, `req_id=ef3399f54c374025`
   - `5_stream_tanglish` (`POST /api/chat/stream`): `HTTP 200`, `elapsed=10702.8ms`, `deltas=4`, `done_status=completed`, `req_id=03e44b6ba0724ce5`
3. **Frontend Verification (`frontend/`, unchanged source after integration):**
   - `npx tsc --noEmit`: exit `0`
   - `npx vitest run`: **`7/7` files, `62/62` tests passed** (`31.27s`)

---

## 6. Remaining Issues & Deployment Actions Required

1. **Changes Not Yet Pushed / Deployed to Render:**
   - All backend/frontend fixes and `GEMINI_ERROR_DIAGNOSIS.md` are verified locally but **not yet pushed to GitHub (`origin/main`)**, so `https://zbot-backend.onrender.com` is still serving the old commit until pushed and redeployed (**Manual Deploy -> Deploy latest commit** in Render if Blueprint auto-deploy is not enabled, plus updating `LLM_MAX_RETRIES=3`, `LLM_GEMINI_THINKING_LEVEL=off`, `LLM_FIRST_TOKEN_TIMEOUT_SECONDS=10` in Render Environment if needed).
2. **External Upstream Latency / Free-Tier Constraints:**
   - Upstream Google Gemini `gemini-3.5-flash` continues to experience intermittent `503 UNAVAILABLE` / `ReadTimeout` capacity spikes outside application control (now handled cleanly via `10s` first-token failover to `gemini-3.5-flash-lite` or clear user-facing retry alerts).
   - Render Free plan instances sleep after inactivity (~25s+ cold start on first request).
3. **Browser Live Check Note:**
   - Live browser deployment on `https://zbot-backend.onrender.com` still reflects the pre-push commit and could not be re-tested against the new fixes until committed, pushed, and deployed on Render.
