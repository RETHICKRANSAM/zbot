# Z Chatbot — Database Schema & RLS Reference

> **Live Supabase Instance:** Project `hmesepehxginplyjmejp` (`ACTIVE_HEALTHY`, PostgreSQL `17.12.0.002`, region `ap-southeast-2`)  
> **Extensions (`extensions` schema):** `pgcrypto`, `vector` (`pgvector`)  
> **Snapshot:** Migrations `001`–`005` as of `HEAD` `96a16b7` (2026-12-28).  
> **Security Notice:** Zero secrets, API keys, tokens, JWTs, emails, or private user data appear in this document.

---

## 1. Migration Status & Drift Summary

| Migration File | Status on Live DB | Summary |
|---|---|---|
| `supabase/migrations/001_initial_schema.sql` | Recorded (`initial_schema`) | Extensions, 7 core tables, triggers, HNSW 1536-dim indexes, RLS, `user-documents` bucket, `match_user_memories` & `match_document_chunks` RPCs |
| `supabase/migrations/002_harden_handle_new_user.sql` | Recorded (`harden_handle_new_user`) | `REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated` |
| `supabase/migrations/003_add_profile_avatar.sql` | Recorded (`add_profile_avatar`) | Adds `profiles.avatar_url TEXT` and updates `handle_new_user()` to sync OAuth `full_name`/`name`/`avatar_url`/`picture` |
| `supabase/migrations/004_generated_images.sql` | **Applied manually outside migration history** *(table exists live; out of scope)* | Creates `public.generated_images`, indexes, RLS policies, and private bucket `z-generated-images` |
| `supabase/migrations/005_rls_hardening.sql` | **Local / additive — NOT yet applied to live DB** | Revokes `EXECUTE` on `public.rls_auto_enable()`, revokes `anon` on `generated_images`, hardens FK ownership checks on `generated_images` & `feedback` `UPDATE` policies |

### Active Live Supabase Security Advisors (3 `WARN` Findings)
1. **`rls_auto_enable()`** executable by `anon` and `authenticated` (2 lints) — addressed locally by `005_rls_hardening.sql`.
2. **Leaked password protection disabled** (1 lint) — enable manually in **Supabase Dashboard → Authentication → Providers → Email**.

### Live Row Counts (Audit Snapshot)
- **8/8 public tables have RLS enabled.**
- `conversations`: 5 rows, `messages`: 30 rows, `profiles`/`generated_images`/`user_memories`/`documents`/`document_chunks`/`feedback`: 0 rows at baseline probe.

---

## 2. Shared Trigger Functions

All functions pin `SET search_path = ''` to prevent search-path hijacking.

| Function | Behavior | Security |
|---|---|---|
| `public.set_updated_at()` | Sets `NEW.updated_at = timezone('utc', now())` `BEFORE UPDATE` | Attached to all 8 tables |
| `public.handle_new_user()` | Auto-provisions `public.profiles` row `AFTER INSERT ON auth.users` (updated in `003` for OAuth name/avatar sync) | `SECURITY DEFINER`; revoked from `PUBLIC, anon, authenticated` (`002`, `003`) |
| `public.bump_conversation_updated_at()` | Updates parent `conversations.updated_at` `AFTER INSERT ON public.messages` | Default invoker |

---

## 3. Tables (All 8 Public Tables)

### 3.1 `public.profiles` (`001` + `003`)
| Column | Type | Constraints / Default |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE` |
| `email` | `TEXT` | nullable |
| `display_name` | `TEXT` | nullable |
| `avatar_url` | `TEXT` | nullable (added in `003_add_profile_avatar.sql`) |
| `theme` | `TEXT` | `NOT NULL DEFAULT 'system' CHECK (theme IN ('system', 'light', 'dark'))` |
| `settings` | `JSONB` | `NOT NULL DEFAULT '{}'::jsonb` (stores provider, model, temperature, max_tokens, system_prompt, web_search_enabled, memory_enabled, auto_speak, preferred_language, voice_*) |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT timezone('utc', now())` |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT timezone('utc', now())` |

### 3.2 `public.conversations` (`001`)
| Column | Type | Constraints / Default |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` |
| `user_id` | `UUID` | `NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE` |
| `title` | `TEXT` | `NOT NULL DEFAULT 'New Chat'` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT timezone('utc', now())` |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT timezone('utc', now())` |

**Index:** `idx_conversations_user_updated` on `(user_id, updated_at DESC)`

### 3.3 `public.messages` (`001`)
| Column | Type | Constraints / Default |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` |
| `conversation_id` | `UUID` | `NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE` |
| `user_id` | `UUID` | `NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE` |
| `role` | `TEXT` | `NOT NULL CHECK (role IN ('user', 'assistant', 'system'))` |
| `content` | `TEXT` | `NOT NULL DEFAULT ''` |
| `status` | `TEXT` | `NOT NULL DEFAULT 'completed' CHECK (status IN ('streaming', 'completed', 'stopped', 'error'))` |
| `model` | `TEXT` | nullable |
| `metadata` | `JSONB` | `NOT NULL DEFAULT '{}'::jsonb` (`client_message_id`, `web_search`, `document_citations`, `generated_image`, `error_code`, `error_message`) |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT timezone('utc', now())` |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT timezone('utc', now())` |

**Indexes:**
- `idx_messages_conversation_created` on `(conversation_id, created_at ASC)`
- `idx_messages_user_id` on `(user_id)`

### 3.4 `public.user_memories` (`001`)
| Column | Type | Constraints / Default |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` |
| `user_id` | `UUID` | `NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE` |
| `content` | `TEXT` | `NOT NULL` |
| `category` | `TEXT` | `NOT NULL DEFAULT 'general'` |
| `embedding` | `extensions.vector(1536)` | nullable (MRL 1536-dim L2-normalized Gemini embedding) |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT timezone('utc', now())` |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT timezone('utc', now())` |

**Indexes:**
- `idx_user_memories_user_created` on `(user_id, created_at DESC)`
- `idx_user_memories_embedding` `USING hnsw (embedding extensions.vector_cosine_ops)`

### 3.5 `public.documents` (`001`)
| Column | Type | Constraints / Default |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` |
| `user_id` | `UUID` | `NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE` |
| `name` | `TEXT` | `NOT NULL` |
| `mime_type` | `TEXT` | `NOT NULL` |
| `size_bytes` | `BIGINT` | `NOT NULL CHECK (size_bytes >= 0)` |
| `storage_path` | `TEXT` | `NOT NULL` |
| `status` | `TEXT` | `NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'ready', 'error'))` |
| `error_message` | `TEXT` | nullable |
| `page_count` | `INTEGER` | nullable |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT timezone('utc', now())` |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT timezone('utc', now())` |

**Index:** `idx_documents_user_created` on `(user_id, created_at DESC)`

### 3.6 `public.document_chunks` (`001`)
| Column | Type | Constraints / Default |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` |
| `document_id` | `UUID` | `NOT NULL REFERENCES public.documents(id) ON DELETE CASCADE` |
| `user_id` | `UUID` | `NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE` |
| `page` | `INTEGER` | `NOT NULL DEFAULT 1` |
| `chunk_index` | `INTEGER` | `NOT NULL DEFAULT 0` |
| `text` | `TEXT` | `NOT NULL` |
| `embedding` | `extensions.vector(1536)` | nullable (MRL 1536-dim L2-normalized Gemini embedding) |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT timezone('utc', now())` |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT timezone('utc', now())` |

**Indexes:**
- `idx_document_chunks_doc_page` on `(document_id, page, chunk_index)`
- `idx_document_chunks_user_id` on `(user_id)`
- `idx_document_chunks_embedding` `USING hnsw (embedding extensions.vector_cosine_ops)`

### 3.7 `public.feedback` (`001`)
| Column | Type | Constraints / Default |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` |
| `message_id` | `UUID` | `NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE` |
| `user_id` | `UUID` | `NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE` |
| `rating` | `SMALLINT` | `NOT NULL CHECK (rating IN (-1, 1))` |
| `comment` | `TEXT` | nullable |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT timezone('utc', now())` |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT timezone('utc', now())` |

**Unique Constraint:** `UNIQUE (message_id, user_id)`  
**Indexes:** `idx_feedback_message_id` on `(message_id)`, `idx_feedback_user_id` on `(user_id)`

### 3.8 `public.generated_images` (`004` — exists live outside migration history; out of scope)
| Column | Type | Constraints / Default |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` |
| `user_id` | `UUID` | `NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE` |
| `conversation_id` | `UUID` | `REFERENCES public.conversations(id) ON DELETE SET NULL` |
| `parent_image_id` | `UUID` | `REFERENCES public.generated_images(id) ON DELETE SET NULL` |
| `original_image_id` | `UUID` | `REFERENCES public.generated_images(id) ON DELETE SET NULL` |
| `prompt` | `TEXT` | `NOT NULL` |
| `model` | `TEXT` | `NOT NULL` |
| `image_type` | `TEXT` | `NOT NULL CHECK (image_type IN ('generated', 'uploaded', 'edited'))` |
| `aspect_ratio` | `TEXT` | `NOT NULL DEFAULT '1:1'` |
| `mime_type` | `TEXT` | `NOT NULL DEFAULT 'image/png'` |
| `storage_path` | `TEXT` | `NOT NULL` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT timezone('utc', now())` |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT timezone('utc', now())` |

**Indexes:**
- `idx_generated_images_user_created` on `(user_id, created_at DESC)`
- `idx_generated_images_conversation_id` on `(conversation_id)`
- `idx_generated_images_parent_id` on `(parent_image_id)`
- `idx_generated_images_original_id` on `(original_image_id)`

---

## 4. Vector Search RPCs (`SECURITY INVOKER`)

Both functions execute with `SECURITY INVOKER` and `SET search_path = ''`, so caller RLS policies always apply. Cosine similarity is computed via `1 - (embedding OPERATOR(extensions.<=>) query_embedding)`.

> **Embedding Dimension Note:** `gemini-embedding-001` and `gemini-embedding-2` output **3072** dimensions by default. Backend `EmbeddingService` explicitly passes `output_dimensionality=1536` and L2-normalizes every vector to match `extensions.vector(1536)`.

### `public.match_user_memories`
```sql
public.match_user_memories(
    query_embedding extensions.vector(1536),
    match_count INTEGER DEFAULT 5,
    similarity_threshold FLOAT DEFAULT 0.65
)
RETURNS TABLE (id UUID, content TEXT, category TEXT, similarity FLOAT)
```
Filters: `um.user_id = (select auth.uid())`, `um.embedding IS NOT NULL`, cosine similarity `>= similarity_threshold`, ordered by cosine distance ascending.

### `public.match_document_chunks`
```sql
public.match_document_chunks(
    query_embedding extensions.vector(1536),
    match_count INTEGER DEFAULT 6,
    similarity_threshold FLOAT DEFAULT 0.60,
    filter_document_id UUID DEFAULT NULL
)
RETURNS TABLE (id UUID, document_id UUID, document_name TEXT, page INTEGER, text TEXT, similarity FLOAT)
```
Joins `public.documents d`, filters `dc.user_id = (select auth.uid())`, `d.user_id = (select auth.uid())`, `d.status = 'ready'`, `dc.embedding IS NOT NULL`, optional `filter_document_id`, cosine similarity `>= similarity_threshold`, ordered by cosine distance ascending.

---

## 5. Private Storage Buckets

| Bucket ID | Public | Limits / Allowed MIME Types | Isolation Policy |
|---|---|---|---|
| `user-documents` (`001`) | `false` | App enforces PDF/TXT/MD/CSV `<= MAX_UPLOAD_SIZE_MB` (default `10 MB`) | `SELECT`/`INSERT`/`UPDATE`/`DELETE` `TO authenticated` where `(select auth.uid())::text = (storage.foldername(name))[1]` |
| `z-generated-images` (`004`, out of scope) | `false` | `file_size_limit = 15728640` (15 MB); `image/png`, `image/jpeg`, `image/webp` | `SELECT`/`INSERT`/`UPDATE`/`DELETE` `TO authenticated` where `(select auth.uid())::text = (storage.foldername(name))[1]` |

---

## 6. Row Level Security (RLS) & Grants Matrix

All policies target `TO authenticated` using `(select auth.uid())` for optimal Postgres planner caching.

| Table | `anon` Grants | `authenticated` Grants | Policy Rules (`SELECT` / `INSERT` / `UPDATE` / `DELETE`) |
|---|---|---|---|
| `profiles` | Revoked (`001`) | `SELECT, INSERT, UPDATE, DELETE` | `auth.uid() = id` |
| `conversations` | Revoked (`001`) | `SELECT, INSERT, UPDATE, DELETE` | `auth.uid() = user_id` |
| `messages` | Revoked (`001`) | `SELECT, INSERT, UPDATE, DELETE` | `auth.uid() = user_id` + `EXISTS` owning `conversations` row on `SELECT`/`INSERT`/`UPDATE WITH CHECK` |
| `user_memories` | Revoked (`001`) | `SELECT, INSERT, UPDATE, DELETE` | `auth.uid() = user_id` |
| `documents` | Revoked (`001`) | `SELECT, INSERT, UPDATE, DELETE` | `auth.uid() = user_id` |
| `document_chunks` | Revoked (`001`) | `SELECT, INSERT, UPDATE, DELETE` | `auth.uid() = user_id` + `EXISTS` owning `documents` row on `SELECT`/`INSERT`/`UPDATE WITH CHECK` |
| `feedback` | Revoked (`001`) | `SELECT, INSERT, UPDATE, DELETE` | `auth.uid() = user_id`; `INSERT` checks owning `messages` row; `005` adds the same `messages` FK ownership check to `UPDATE WITH CHECK` *(not yet applied live)* |
| `generated_images` | **Revoked in `005`** *(not yet applied live)* | `SELECT, INSERT, UPDATE, DELETE` | `auth.uid() = user_id`; `004` `INSERT` checks `conversation_id`; `005` adds `conversation_id`, `parent_image_id`, and `original_image_id` ownership checks to both `INSERT` & `UPDATE WITH CHECK` *(not yet applied live)* |

---

## 7. Entity-Relationship Summary

```mermaid
erDiagram
    AUTH_USERS ||--o| PROFILES : "id"
    AUTH_USERS ||--o{ CONVERSATIONS : "user_id"
    CONVERSATIONS ||--o{ MESSAGES : "conversation_id"
    MESSAGES ||--o{ FEEDBACK : "message_id"
    AUTH_USERS ||--o{ USER_MEMORIES : "user_id"
    AUTH_USERS ||--o{ DOCUMENTS : "user_id"
    DOCUMENTS ||--o{ DOCUMENT_CHUNKS : "document_id"
    CONVERSATIONS ||--o{ GENERATED_IMAGES : "conversation_id"
    GENERATED_IMAGES ||--o{ GENERATED_IMAGES : "parent/original"
```
