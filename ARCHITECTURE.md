# Z Chatbot — System Architecture

> **Snapshot:** Repository `HEAD` `96a16b7` (2026-12-28)  
> **Scope Note:** Image generation and editing modules (`images.router`, `ImageService`, `ImageStudio`, `004_generated_images.sql`) exist in the repository from an earlier cycle and remain wired behind `FEATURE_IMAGE_GENERATION`, but **image features were explicitly out of scope for this completion cycle**.  
> **Security Notice:** This document contains zero secrets, API keys, tokens, JWTs, emails, or private user data.

---

## 1. High-Level System Overview

Z Chatbot is a full-stack, multi-client AI assistant built around a **zero-secret client boundary**. Browser and mobile clients authenticate directly with Supabase Auth and send the user's Supabase Bearer JWT to a stateless FastAPI backend. All LLM, embedding, web search, voice, and database mutations execute server-side or strictly under the caller's JWT with PostgreSQL Row Level Security (RLS).

| Layer | Technology | Directory / Service | Responsibility |
|---|---|---|---|
| **Web Frontend** | React 19, TypeScript 5.8 (strict), Vite 6, Tailwind CSS v4 | `frontend/` | SPA hosted on GitHub Pages (`/zbot/`), Obsidian Monochrome Glass (dark) & Pearl-White Glass (light) UI, SSE streaming, Settings, Memory & Document modals, Web Speech API fallback, Markdown export |
| **Android Client (Scaffold)** | Flutter (`>= 3.22`), Dart (`>= 3.4`), `supabase_flutter` | `flutter_app/` | Standalone Android client using `--dart-define` only (no secrets); supports auth, SSE chat, stop/regenerate/edit, citations, memories, documents, voice, and account export/delete |
| **Legacy Mobile Scaffold** | Expo / React Native (`expo ~58`, `react-native 0.88`) | `mobile/` | Existing React Native/Expo scaffold retained untouched alongside `flutter_app/` |
| **Backend API** | FastAPI, Python 3.13, `httpx`, `google-genai`, `elevenlabs`, `pypdf` | `backend/` | JWT verification, CORS & `X-Request-Id` middleware, sliding-window rate limiting, chat orchestration, SSE streaming, RAG/memory retrieval, Tavily web search, ElevenLabs STT/TTS, account privacy export/delete |
| **Database & Auth** | Supabase PostgreSQL 17.12 + `pgvector` + Storage + Auth | `supabase/migrations/` | 8 RLS-isolated public tables, HNSW 1536-dim cosine indexes, `SECURITY INVOKER` vector RPCs, private storage buckets (`user-documents`, `z-generated-images`), email/password & Google OAuth |
| **LLM & Embeddings** | Google Gemini (`google-genai` SDK) | `llm_service.py`, `embedding_service.py` | Streaming chat (`gemini-3.5-flash-lite`, `gemini-flash-lite-latest`, `gemini-3.5-flash`) with `ThinkingConfig(minimal)` + L2-normalized 1536-dim MRL embeddings (`gemini-embedding-001`) |
| **Web Search** | Tavily Search API | `web_search_service.py` | Real-time web grounding with contextual query rewriting, URL sanitization, and `<web_search_results>` untrusted-data framing |
| **Voice (STT / TTS)** | ElevenLabs (`scribe_v2` / `eleven_flash_v2_5`) | `voice_service.py` | 15-language STT transcription, curated premade voice catalog, preview synthesis, progressive MP3 streaming TTS with LRU cache |

### Locked Design Decisions
- **Theme System:** Obsidian Monochrome Glass (dark mode) and Pearl-White Glass (light mode); strict monochrome tokens with `prefers-reduced-motion` support.
- **Web Search Toggle:** Lives strictly inside **Settings** (not in the Composer toolbar).
- **Mobile Strategy:** Standalone Flutter Android client (`flutter_app/`) scaffolded without modifying or removing the existing Expo app (`mobile/`).

---

## 2. System Topology Flowchart

```mermaid
flowchart TB
    subgraph Clients["Clients (Zero Backend Secrets)"]
        WEB["Web App (React 19 + Vite)\nGitHub Pages /zbot/"]
        FLUTTER["Flutter Android Client\nflutter_app/ (--dart-define)"]
        EXPO["Expo / React Native Scaffold\nmobile/ (EXPO_PUBLIC_*)"]
    end

    subgraph Backend["FastAPI Backend (backend/app/main.py — Render Docker)"]
        MW["Middleware\nX-Request-Id • CORS Allowlist • Error Envelope • Rate Limiter"]
        AUTH["Auth Dependency\n3-Tier JWT: HS* → JWKS Cache → /auth/v1/user"]

        subgraph Routers["Mounted Routers"]
            R_HEALTH["health.router\n/api/health, /api/config"]
            R_AUTH["auth.router\n/api/auth/me"]
            R_SET["settings.router\n/api/settings"]
            R_CONV["conversations.router\n/api/conversations"]
            R_CHAT["chat.router\n/api/chat, /stream, /edit, /stop"]
            R_MEM["memories.router\n/api/memories"]
            R_DOC["documents.router\n/api/documents"]
            R_FB["feedback.router\n/api/feedback"]
            R_ACC["account.router\n/api/account, /export"]
            R_VOICE["voice.router\n/api/voice/*"]
            R_IMG["images.router (out of scope)\n/api/images/*"]
        end

        subgraph Services["Core Services"]
            S_CHAT["ChatService\nActiveStreamRegistry • SSE • Checkpoints"]
            S_LLM["LLMService\ngoogle-genai • Retries • Minimal Thinking"]
            S_EMB["EmbeddingService\ngemini-embedding-001 • 1536-dim L2 Norm"]
            S_MEM["MemoryService\nSave/Edit/Delete • Semantic Retrieval"]
            S_DOC["DocumentService\npypdf • Chunk/Overlap • Citations"]
            S_WEB["TavilySearchService\nContextual Query • Untrusted Framing"]
            S_VOICE["ElevenLabsVoiceService\nSTT/TTS • LRU MP3 Cache"]
            S_ML["multilingual_service\n15-Language Script & Code-Switch"]
        end

        DB_CLIENT["SupabaseUserDB\nanon key + Caller Bearer JWT (RLS)"]
    end

    subgraph Supabase["Supabase (Postgres 17 + pgvector + Storage)"]
        SB_AUTH["Supabase Auth\nEmail/Password + Google OAuth + JWKS"]
        SB_PG["PostgreSQL 17 + pgvector\n8 Public Tables (RLS Enabled)\nHNSW 1536-dim • SECURITY INVOKER RPCs"]
        SB_STORE["Private Storage Buckets\nuser-documents • z-generated-images"]
    end

    subgraph External["External AI Providers (Backend Only)"]
        GEMINI["Google Gemini API\nChat Streaming & Embeddings"]
        TAVILY["Tavily Search API\nReal-Time Web Grounding"]
        ELEVEN["ElevenLabs API\nScribe v2 STT & Flash v2.5 TTS"]
    end

    WEB -->|"HTTPS + Bearer JWT / SSE"| MW
    FLUTTER -->|"HTTPS + Bearer JWT / SSE"| MW
    EXPO -->|"HTTPS + Bearer JWT"| MW
    WEB -.->|"Public OAuth / Session"| SB_AUTH
    FLUTTER -.->|"Deep Link OAuth"| SB_AUTH
    EXPO -.->|"Deep Link OAuth"| SB_AUTH

    MW --> AUTH
    AUTH -.->|"JWKS / User Fallback"| SB_AUTH
    AUTH --> Routers

    R_CHAT --> S_CHAT
    S_CHAT --> S_LLM
    S_CHAT --> S_MEM
    S_CHAT --> S_DOC
    S_CHAT --> S_WEB
    S_CHAT --> S_ML
    R_MEM --> S_MEM
    R_DOC --> S_DOC
    S_MEM --> S_EMB
    S_DOC --> S_EMB
    R_VOICE --> S_VOICE
    S_VOICE --> S_ML
    R_SET & R_CONV & R_FB & R_ACC & S_CHAT & S_MEM & S_DOC --> DB_CLIENT

    DB_CLIENT -->|"PostgREST / RPC (Caller JWT)"| SB_PG
    DB_CLIENT -->|"Storage API (Caller JWT)"| SB_STORE

    S_LLM --> GEMINI
    S_EMB --> GEMINI
    S_WEB --> TAVILY
    S_VOICE --> ELEVEN
```

---

## 3. Chat Turn Sequence Diagram (Memory + RAG + Web Search + SSE)

This sequence matches `backend/app/routers/chat.py` and `backend/app/services/chat_service.py`:

```mermaid
sequenceDiagram
    actor User
    participant Client as Web / Flutter Client
    participant API as FastAPI (chat.router)
    participant Auth as Auth Dependency
    participant CS as ChatService
    participant DB as SupabaseUserDB (RLS)
    participant CTX as Memory / Document Services
    participant Web as TavilySearchService
    participant LLM as LLMService (Gemini)

    User->>Client: Submit prompt (or edit/regenerate)
    Client->>API: POST /api/chat/stream (or /api/chat/edit)\nAuthorization: Bearer JWT
    API->>Auth: Verify JWT (HS* / JWKS / /auth/v1/user)
    Auth-->>API: AuthenticatedUser(id, access_token)
    API->>API: enforce_chat_rate_limit(user_id, rightmost XFF IP)
    API->>CS: prepare_turn() / edit_and_prepare_turn()
    CS->>DB: Load profile, conversation, history & persist user/assistant rows
    par Optional fail-soft context retrieval (when flags enabled)
        CS->>CTX: retrieve_relevant_memories()
        CTX->>DB: RPC match_user_memories (1536-dim L2-norm)
        CS->>CTX: search_documents() (skipped if no ready docs)
        CTX->>DB: RPC match_document_chunks (1536-dim L2-norm)
    end
    Note over CS: Embedding failures are caught cleanly\nso chat streaming never breaks
    CS-->>Client: SSE event: meta
    opt Document citations found
        CS-->>Client: SSE event: document_citations
    end
    opt Web search enabled & query requires grounding
        CS-->>Client: SSE event: search_status (searching)
        CS->>Web: search(contextual_query)
        Web-->>CS: Grounded snippets (<web_search_results>) + sanitized URLs
        CS-->>Client: SSE event: search_status (grounded / unavailable / quota_exhausted)
    end
    CS->>LLM: stream_completion(messages, ThinkingLevel.MINIMAL)
    loop Token chunks (8s : keep-alive during stalls)
        LLM-->>CS: delta text (single jittered retry layer on 408/429/5xx)
        CS-->>Client: SSE event: delta
        Note over CS,DB: Async partial DB checkpoint every 600 chars
    end
    CS->>DB: Finalize assistant message (content, status, metadata)
    CS-->>Client: SSE event: done
    opt User clicks Stop mid-stream
        Client->>API: POST /api/chat/stop (conversation_id, message_id)
        API->>CS: Set stop_event, cancel in-flight task, persist status="stopped"
    end
```

---

## 4. Document Ingestion & RAG Architecture

Implemented in `backend/app/services/document_service.py`, `backend/app/services/embedding_service.py`, and `backend/app/routers/documents.py`:

```mermaid
flowchart LR
    UP["POST /api/documents\n(multipart upload)"] --> VAL["Validate ext/MIME/magic/size\nPDF, TXT, MD, CSV (<= MAX_UPLOAD_SIZE_MB)"]
    VAL --> EXT["Extract text\npypdf (<=500 pages) or UTF-8 decode"]
    EXT --> CHK["Chunk text with overlap\nRAG_CHUNK_SIZE=900, OVERLAP=150"]
    CHK --> EMB["EmbeddingService\ngemini-embedding-001\noutput_dimensionality=1536 + L2 norm"]
    EMB --> STO["Upload raw file to private\nSupabase Storage: user-documents"]
    EMB --> INS["Insert metadata (documents)\n+ vectors (document_chunks)"]
    INS --> QRY["Search / Chat Turn\nRPC match_document_chunks (RLS)"]
    QRY --> FRM["Untrusted-data framing\n<document_excerpts> + deduplicated citations"]
```

- **Prompt-Injection Defense:** External/stored text injected into system prompts is wrapped in explicit untrusted-data XML blocks with closing-tag escaping:
  - Tavily snippets → `<web_search_results>`
  - Saved memories → `<user_memories>`
  - Document excerpts → `<document_excerpts>`
- **Embedding Normalization:** Gemini embedding models (`gemini-embedding-001`, `gemini-embedding-2`) default to **3072** dimensions. `EmbeddingService` explicitly requests `output_dimensionality=1536` (Matryoshka Representation Learning / MRL) to match `extensions.vector(1536)` and applies explicit `l2_normalize()` before storage and querying.

---

## 5. Key Architectural Properties

1. **Multilingual Coverage (15 Languages):** `multilingual_service.py` and `schemas/voice.py` support `auto`, `english`, `tamil`, `tanglish`, `hindi`, `telugu`, `malayalam`, `kannada`, `bengali`, `marathi`, `gujarati`, `punjabi`, `odia`, `assamese`, and `urdu`. Script detection handles Devanagari danda exclusions so Assamese, Bengali, Odia, and Punjabi remain distinct; `tanglish` and `auto` omit forced TTS ISO codes to allow natural code-switching.
2. **In-Memory Single-Worker State:** `ActiveStreamRegistry` (active stop events, conversation busy locks, and 900s `client_message_id` idempotency cache), `SlidingWindowRateLimiter` (with periodic expired-key pruning), `SupabaseUserDB` 60s profile cache, JWKS key cache (1h TTL), `/auth/v1/user` fallback cache (45s TTL), and ElevenLabs MP3 LRU cache (900s TTL, 64 entries) all live in-process. Horizontal scaling beyond 1 worker would require a shared store (e.g. Redis).
3. **Frontend Performance & Safe Rendering:**
   - Lazy-loaded chunks: `SettingsModal`, `MemoriesModal`, `DocumentsModal`, `ImageStudio`.
   - Manual vendor chunks in `frontend/vite.config.ts`: `vendor-react`, `vendor-supabase`, `vendor-markdown`, `vendor-icons`.
   - Safe Markdown pipeline in `MarkdownRenderer.tsx`: `react-markdown` → `remark-gfm` → `rehype-sanitize` **before** `rehype-highlight` (no raw HTML injection).
   - Keyboard shortcuts wired in `App.tsx`: `Ctrl/Cmd+K` (search chats), `Alt+N` (new chat), `Ctrl/Cmd+,` (settings), `Esc` (stop active stream when no modal is open).
   - Pagination (`limit=50`, `offset`) on sidebar conversations with a **Load more** button.
   - Browser Web Speech API (`speechRecognition.ts`) provides optional dictation fallback with 15-language BCP-47 mapping when `MediaRecorder`/ElevenLabs STT is unavailable; `getUserMedia` is never called on mount.
