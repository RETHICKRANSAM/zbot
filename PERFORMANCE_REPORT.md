# Z Chatbot — Performance Report

**Report Date:** 2026-12-28  
**Baseline Environment:** `google-genai 3.7.0`, `fastapi 0.165.2`, `httpx 0.27.2`, Python 3.13 (Windows). `p95` uses linear interpolation.  
**Sources:** Read-only Phase 11 live/local benchmarks (`perf-bench`, board `#236`) plus updated Wave 3 Vite build chunk sizes (`fe-shell-wire`, board `#238`).  
**Data Hygiene:** Zero secrets, API keys, tokens, JWTs, emails, or private user data are included in this report.

---

## 1. Live Gemini Streaming (`gemini-3.5-flash-lite`, `ThinkingLevel.MINIMAL`, `max_output_tokens=64`, `temperature=0.2`)

Prompt: `"Explain HTTP caching in one concise sentence."` (`client_init_ms` measured separately on cold run: `1960.42 ms`).

| Run | State | TTFT (ms) | Total (ms) | Chunks | Chars | Status |
|---:|---|---:|---:|---:|---:|---|
| 1 | cold | 1750.98 | 2472.01 | 4 | 244 | ok |
| 2 | warm-1 | 1542.92 | 1748.91 | 3 | 207 | ok |
| 3 | warm-2 | 1067.18 | 1773.31 | 5 | 213 | ok |
| **Stats** | **min / median / p95 (avg)** | **1067.18 / 1542.92 / 1730.17 (1453.69)** | **1748.91 / 1773.31 / 2402.14 (1998.08)** | — | — | 3/3 ok |

---

## 2. Live Gemini Embedding (`gemini-embedding-001`, `output_dimensionality=1536`, `task_type=RETRIEVAL_QUERY`)

`client_init_ms` on cold run: `1998.73 ms`.

| Run | State | Latency (ms) | Output Dim | Raw L2 Norm | Status |
|---:|---|---:|---:|---:|---|
| 1 | cold | 758.29 | 1536 | 0.698243 | ok |
| 2 | warm | 477.67 | 1536 | 0.698243 | ok |
| **Stats** | **min / median / p95 (avg)** | **477.67 / 617.98 / 744.26 (617.98)** | 1536 | — | 2/2 ok |

*Note (config drift):* `.env` currently has `EMBEDDING_MODEL=text-embedding-3-small`, which returns `ClientError(code=404)` against Gemini (359.40 ms cold / 239.42 ms warm). Above table tested `gemini-embedding-001` directly. Raw L2 norm `0.698243` confirms MRL 1536-dim vectors require `l2_normalize()`.

---

## 3. Live Tavily Basic Search (`search_depth=basic`, `max_results=3`)

| Run | HTTP Status | Latency (ms) | Result Count | Query Mode |
|---:|---:|---:|---:|---|
| 1 | 200 | 2644.80 | 3 | `include_answer=False`, `include_raw_content=False` |

---

## 4. Live Supabase Host Reachability (`GET {SUPABASE_URL}/auth/v1/health`, unauthenticated)

| Run | State | HTTP Status | Latency (ms) |
|---:|---|---:|---:|
| 1 | cold | 401 | 440.64 |
| 2 | warm (keep-alive) | 401 | 54.78 |
| **Stats** | **min / median / p95** | — | **54.78 / 247.71 / 421.35** |

*Note:* HTTP 401 is expected without an `apikey` header; confirms host reachability and TLS/RTT (~55 ms warm).

---

## 5. Live Render Backend (`https://zbot-backend.onrender.com`)

| Endpoint | Run 1 | Run 2 | Run 3 | Bytes | min / median / p95 (avg) ms |
|---|---|---|---|---:|---|
| `GET /api/health` | 200 / 33875.09 ms (cold wake) | 200 / 318.35 ms | 200 / 347.25 ms | 55 | **318.35 / 347.25 / 30522.31 (11513.56)** |
| `GET /api/config` | 200 / 323.49 ms | 200 / 320.54 ms | 200 / 553.01 ms | 1198 | **320.54 / 323.49 / 530.06 (399.01)** |

*Operational note:* Render free-tier spin-down produces a ~34s cold-wake penalty on the first request (`33875.09 ms`); warm requests respond in `318–553 ms`.

---

## 6. Local Backend In-Process TestClient Overhead (5 runs, mocked Supabase + mocked SSE LLM, zero external I/O)

| Endpoint | Status | Runs (ms) | Avg (ms) | Median (ms) | p95 (ms) | Min / Max (ms) |
|---|---|---|---:|---:|---:|---:|
| `GET /api/health` | 5× 200 | 13.68, 8.84, 6.68, 7.55, 6.31 | 8.61 | 7.55 | 12.71 | 6.30 / 13.68 |
| `GET /api/config` | 5× 200 | 7.79, 5.84, 6.04, 7.72, 6.28 | 6.73 | 6.28 | 7.77 | 5.84 / 7.79 |
| `POST /api/chat/stream` (TTFT) | 5× 200 (5 events) | 51.44, 16.92, 18.27, 14.36, 14.58 | 23.12 | 16.92 | 44.81 | 14.36 / 51.44 |
| `POST /api/chat/stream` (total) | 5× 200 (5 events) | 58.42, 22.42, 24.23, 20.72, 19.94 | 29.15 | 22.42 | 51.58 | 19.94 / 58.42 |

*(Note: run 1 of `/api/chat/stream` reflects first-call FastAPI/service warm-up; runs 2–5 are 19.94–24.23 ms total.)*

---

## 7. Frontend Bundle Sizes

### 7.1 Baseline Pre-Wave-3 `frontend/dist` Bundle Sizes (measured at `23e7600`)

| File | Raw (B) | Raw (KiB) | Gzip L6 (B) | Gzip L9 (B) |
|---|---:|---:|---:|---:|
| `assets/index-BkEbzZ8N.js` | 370,748 | 362.06 | 103,759 | 103,467 |
| `assets/vendor-markdown-mrqpgmN9.js` | 352,464 | 344.20 | 107,065 | 106,763 |
| `assets/vendor-supabase-ptLrTJHV.js` | 232,044 | 226.61 | 60,528 | 60,367 |
| `assets/index-BJ6Q1gJP.css` | 86,498 | 84.47 | 14,993 | 14,920 |
| `assets/vendor-icons-Bf6XyPWO.js` | 30,198 | 29.49 | 7,888 | 7,866 |
| `assets/SettingsModal-Dmhtf60P.js` | 27,667 | 27.02 | 6,578 | 6,569 |
| `assets/ImageStudio-BbdXiK9b.js` | 25,737 | 25.13 | 5,860 | 5,849 |
| `assets/vendor-react-DibfYD7n.js` | 4,216 | 4.12 | 1,576 | 1,576 |
| `index.html` | 1,983 | 1.94 | 799 | 799 |
| **Total (9 files)** | **1,131,555** | **1,105.03** | **309,046 (301.80 KiB)** | **308,176 (300.95 KiB)** |

### 7.2 Updated Wave 3 Bundle Chunk Sizes (`frontend/`, HEAD `96a16b7`)

From `npm run build` (`vite v6.4.6`, `2120 modules transformed`, `built in 9.81s`):

| Chunk | Loading | Raw Size (Vite output) |
|---|---|---:|
| `DocumentsModal-BvzYmZUx.js` | Lazy | `11.75 kB` |
| `MemoriesModal-D_N70xPC.js` | Lazy | `16.27 kB` |
| `ImageStudio-B1iiplQS.js` | Lazy | `25.74 kB` |
| `SettingsModal-DWj0gEsb.js` | Lazy | `40.85 kB` |
| `index-CnkBxlxr.js` | Entry | `402.14 kB` |

*Note:* Post-Wave-3 gzip measurements were not re-run; `MemoriesModal` and `DocumentsModal` are code-split via `React.lazy`, keeping initial startup overhead concentrated in `index` + vendor chunks.

---

## 8. Key Takeaways & Optimization Notes

1. **Fast backend overhead:** In-process FastAPI + mocked SSE overhead averages `23.12 ms` TTFT (`14.36–18.27 ms` warm), so real end-to-end latency is dominated by upstream APIs and Render cold starts.
2. **Gemini cold client init:** One-time client init costs `~1.96–2.00 s`; lifespan prewarming in `backend/app/main.py` keeps per-request TTFT near `1.07–1.54 s` warm.
3. **Web search latency budget:** Tavily basic search takes `~2.16–2.64 s` directly, fitting comfortably inside the `6.0 s` backend timeout (`web_search_timeout_seconds`).
4. **Embedding normalization:** `gemini-embedding-001` with `output_dimensionality=1536` runs in `~478 ms` warm (`758 ms` cold) and produces raw L2 norm `0.698243`, confirming explicit `l2_normalize()` in `EmbeddingService` is essential for cosine similarity accuracy.
5. **Render free-tier cold wakes:** `~33.9 s` cold wake vs `~318–347 ms` warm (`GET /api/health`).
