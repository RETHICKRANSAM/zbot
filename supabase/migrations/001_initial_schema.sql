-- ============================================================================
-- Z Chatbot — Initial Schema, Indexes, Triggers, and Row Level Security (RLS)
-- Compatible with Supabase PostgreSQL + pgvector
-- ============================================================================

-- Extensions (installed in `extensions` schema per Supabase best practices)
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;

-- ----------------------------------------------------------------------------
-- Shared Trigger Functions (pinned search_path)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    NEW.updated_at = timezone('utc', now());
    RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 1. profiles (user details and settings)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    email TEXT,
    display_name TEXT,
    theme TEXT NOT NULL DEFAULT 'system' CHECK (theme IN ('system', 'light', 'dark')),
    settings JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at
    BEFORE UPDATE ON public.profiles
    FOR EACH ROW
    EXECUTE FUNCTION public.set_updated_at();

-- Auto-provision profile on user sign-up
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    INSERT INTO public.profiles (id, email, display_name)
    VALUES (
        NEW.id,
        NEW.email,
        COALESCE(NEW.raw_user_meta_data ->> 'display_name', split_part(COALESCE(NEW.email, ''), '@', 1))
    )
    ON CONFLICT (id) DO NOTHING;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
    AFTER INSERT ON auth.users
    FOR EACH ROW
    EXECUTE FUNCTION public.handle_new_user();

-- ----------------------------------------------------------------------------
-- 2. conversations (chats)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.conversations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    title TEXT NOT NULL DEFAULT 'New Chat',
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_conversations_user_updated
    ON public.conversations (user_id, updated_at DESC);

DROP TRIGGER IF EXISTS trg_conversations_updated_at ON public.conversations;
CREATE TRIGGER trg_conversations_updated_at
    BEFORE UPDATE ON public.conversations
    FOR EACH ROW
    EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 3. messages (turns)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
    content TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('streaming', 'completed', 'stopped', 'error')),
    model TEXT,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_messages_conversation_created
    ON public.messages (conversation_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_messages_user_id
    ON public.messages (user_id);

DROP TRIGGER IF EXISTS trg_messages_updated_at ON public.messages;
CREATE TRIGGER trg_messages_updated_at
    BEFORE UPDATE ON public.messages
    FOR EACH ROW
    EXECUTE FUNCTION public.set_updated_at();

CREATE OR REPLACE FUNCTION public.bump_conversation_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    UPDATE public.conversations
    SET updated_at = timezone('utc', now())
    WHERE id = NEW.conversation_id;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_messages_bump_conversation ON public.messages;
CREATE TRIGGER trg_messages_bump_conversation
    AFTER INSERT ON public.messages
    FOR EACH ROW
    EXECUTE FUNCTION public.bump_conversation_updated_at();

-- ----------------------------------------------------------------------------
-- 4. user_memories (long-term memory for R2)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_memories (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'general',
    embedding extensions.vector(1536),
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_user_memories_user_created
    ON public.user_memories (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_user_memories_embedding
    ON public.user_memories USING hnsw (embedding extensions.vector_cosine_ops);

DROP TRIGGER IF EXISTS trg_user_memories_updated_at ON public.user_memories;
CREATE TRIGGER trg_user_memories_updated_at
    BEFORE UPDATE ON public.user_memories
    FOR EACH ROW
    EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 5. documents (uploaded files and processing status for R2)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.documents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes BIGINT NOT NULL CHECK (size_bytes >= 0),
    storage_path TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'ready', 'error')),
    error_message TEXT,
    page_count INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_documents_user_created
    ON public.documents (user_id, created_at DESC);

DROP TRIGGER IF EXISTS trg_documents_updated_at ON public.documents;
CREATE TRIGGER trg_documents_updated_at
    BEFORE UPDATE ON public.documents
    FOR EACH ROW
    EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 6. document_chunks (chunked pages + vector embeddings for R2 RAG)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.document_chunks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    document_id UUID NOT NULL REFERENCES public.documents(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    page INTEGER NOT NULL DEFAULT 1,
    chunk_index INTEGER NOT NULL DEFAULT 0,
    text TEXT NOT NULL,
    embedding extensions.vector(1536),
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_document_chunks_doc_page
    ON public.document_chunks (document_id, page, chunk_index);

CREATE INDEX IF NOT EXISTS idx_document_chunks_user_id
    ON public.document_chunks (user_id);

CREATE INDEX IF NOT EXISTS idx_document_chunks_embedding
    ON public.document_chunks USING hnsw (embedding extensions.vector_cosine_ops);

DROP TRIGGER IF EXISTS trg_document_chunks_updated_at ON public.document_chunks;
CREATE TRIGGER trg_document_chunks_updated_at
    BEFORE UPDATE ON public.document_chunks
    FOR EACH ROW
    EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 7. feedback (ratings per assistant message for R2)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.feedback (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    message_id UUID NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    rating SMALLINT NOT NULL CHECK (rating IN (-1, 1)),
    comment TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
    UNIQUE (message_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_feedback_message_id
    ON public.feedback (message_id);

CREATE INDEX IF NOT EXISTS idx_feedback_user_id
    ON public.feedback (user_id);

DROP TRIGGER IF EXISTS trg_feedback_updated_at ON public.feedback;
CREATE TRIGGER trg_feedback_updated_at
    BEFORE UPDATE ON public.feedback
    FOR EACH ROW
    EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- Explicit Grants for Authenticated Role (anon has no direct table access)
-- ----------------------------------------------------------------------------
REVOKE ALL ON public.profiles, public.conversations, public.messages,
    public.user_memories, public.documents, public.document_chunks, public.feedback FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.profiles, public.conversations, public.messages,
    public.user_memories, public.documents, public.document_chunks, public.feedback TO authenticated;

-- ============================================================================
-- Row Level Security (RLS) Policies — Strict Per-User Isolation
-- Uses `TO authenticated` and `(select auth.uid())` for optimal query plans.
-- ============================================================================

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_memories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.feedback ENABLE ROW LEVEL SECURITY;

-- profiles
CREATE POLICY profiles_select_own ON public.profiles
    FOR SELECT TO authenticated
    USING ((select auth.uid()) = id);
CREATE POLICY profiles_insert_own ON public.profiles
    FOR INSERT TO authenticated
    WITH CHECK ((select auth.uid()) = id);
CREATE POLICY profiles_update_own ON public.profiles
    FOR UPDATE TO authenticated
    USING ((select auth.uid()) = id)
    WITH CHECK ((select auth.uid()) = id);
CREATE POLICY profiles_delete_own ON public.profiles
    FOR DELETE TO authenticated
    USING ((select auth.uid()) = id);

-- conversations
CREATE POLICY conversations_select_own ON public.conversations
    FOR SELECT TO authenticated
    USING ((select auth.uid()) = user_id);
CREATE POLICY conversations_insert_own ON public.conversations
    FOR INSERT TO authenticated
    WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY conversations_update_own ON public.conversations
    FOR UPDATE TO authenticated
    USING ((select auth.uid()) = user_id)
    WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY conversations_delete_own ON public.conversations
    FOR DELETE TO authenticated
    USING ((select auth.uid()) = user_id);

-- messages (verified against both user_id and parent conversation ownership)
CREATE POLICY messages_select_own ON public.messages
    FOR SELECT TO authenticated
    USING (
        (select auth.uid()) = user_id
        AND EXISTS (
            SELECT 1 FROM public.conversations c
            WHERE c.id = messages.conversation_id AND c.user_id = (select auth.uid())
        )
    );
CREATE POLICY messages_insert_own ON public.messages
    FOR INSERT TO authenticated
    WITH CHECK (
        (select auth.uid()) = user_id
        AND EXISTS (
            SELECT 1 FROM public.conversations c
            WHERE c.id = messages.conversation_id AND c.user_id = (select auth.uid())
        )
    );
CREATE POLICY messages_update_own ON public.messages
    FOR UPDATE TO authenticated
    USING ((select auth.uid()) = user_id)
    WITH CHECK (
        (select auth.uid()) = user_id
        AND EXISTS (
            SELECT 1 FROM public.conversations c
            WHERE c.id = messages.conversation_id AND c.user_id = (select auth.uid())
        )
    );
CREATE POLICY messages_delete_own ON public.messages
    FOR DELETE TO authenticated
    USING ((select auth.uid()) = user_id);

-- user_memories
CREATE POLICY user_memories_select_own ON public.user_memories
    FOR SELECT TO authenticated
    USING ((select auth.uid()) = user_id);
CREATE POLICY user_memories_insert_own ON public.user_memories
    FOR INSERT TO authenticated
    WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY user_memories_update_own ON public.user_memories
    FOR UPDATE TO authenticated
    USING ((select auth.uid()) = user_id)
    WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY user_memories_delete_own ON public.user_memories
    FOR DELETE TO authenticated
    USING ((select auth.uid()) = user_id);

-- documents
CREATE POLICY documents_select_own ON public.documents
    FOR SELECT TO authenticated
    USING ((select auth.uid()) = user_id);
CREATE POLICY documents_insert_own ON public.documents
    FOR INSERT TO authenticated
    WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY documents_update_own ON public.documents
    FOR UPDATE TO authenticated
    USING ((select auth.uid()) = user_id)
    WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY documents_delete_own ON public.documents
    FOR DELETE TO authenticated
    USING ((select auth.uid()) = user_id);

-- document_chunks
CREATE POLICY document_chunks_select_own ON public.document_chunks
    FOR SELECT TO authenticated
    USING (
        (select auth.uid()) = user_id
        AND EXISTS (
            SELECT 1 FROM public.documents d
            WHERE d.id = document_chunks.document_id AND d.user_id = (select auth.uid())
        )
    );
CREATE POLICY document_chunks_insert_own ON public.document_chunks
    FOR INSERT TO authenticated
    WITH CHECK (
        (select auth.uid()) = user_id
        AND EXISTS (
            SELECT 1 FROM public.documents d
            WHERE d.id = document_chunks.document_id AND d.user_id = (select auth.uid())
        )
    );
CREATE POLICY document_chunks_update_own ON public.document_chunks
    FOR UPDATE TO authenticated
    USING ((select auth.uid()) = user_id)
    WITH CHECK (
        (select auth.uid()) = user_id
        AND EXISTS (
            SELECT 1 FROM public.documents d
            WHERE d.id = document_chunks.document_id AND d.user_id = (select auth.uid())
        )
    );
CREATE POLICY document_chunks_delete_own ON public.document_chunks
    FOR DELETE TO authenticated
    USING ((select auth.uid()) = user_id);

-- feedback
CREATE POLICY feedback_select_own ON public.feedback
    FOR SELECT TO authenticated
    USING ((select auth.uid()) = user_id);
CREATE POLICY feedback_insert_own ON public.feedback
    FOR INSERT TO authenticated
    WITH CHECK (
        (select auth.uid()) = user_id
        AND EXISTS (
            SELECT 1 FROM public.messages m
            WHERE m.id = feedback.message_id AND m.user_id = (select auth.uid())
        )
    );
CREATE POLICY feedback_update_own ON public.feedback
    FOR UPDATE TO authenticated
    USING ((select auth.uid()) = user_id)
    WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY feedback_delete_own ON public.feedback
    FOR DELETE TO authenticated
    USING ((select auth.uid()) = user_id);

-- ============================================================================
-- Private Storage Bucket for User Documents (R2)
-- ============================================================================
INSERT INTO storage.buckets (id, name, public)
VALUES ('user-documents', 'user-documents', false)
ON CONFLICT (id) DO NOTHING;

CREATE POLICY "Users can read own documents in storage"
    ON storage.objects FOR SELECT TO authenticated
    USING (
        bucket_id = 'user-documents'
        AND (select auth.uid())::text = (storage.foldername(name))[1]
    );

CREATE POLICY "Users can upload own documents to storage"
    ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (
        bucket_id = 'user-documents'
        AND (select auth.uid())::text = (storage.foldername(name))[1]
    );

CREATE POLICY "Users can update own documents in storage"
    ON storage.objects FOR UPDATE TO authenticated
    USING (
        bucket_id = 'user-documents'
        AND (select auth.uid())::text = (storage.foldername(name))[1]
    )
    WITH CHECK (
        bucket_id = 'user-documents'
        AND (select auth.uid())::text = (storage.foldername(name))[1]
    );

CREATE POLICY "Users can delete own documents in storage"
    ON storage.objects FOR DELETE TO authenticated
    USING (
        bucket_id = 'user-documents'
        AND (select auth.uid())::text = (storage.foldername(name))[1]
    );

-- ============================================================================
-- RLS-Safe Vector Search Helpers (SECURITY INVOKER executes caller's RLS)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.match_user_memories(
    query_embedding extensions.vector(1536),
    match_count INTEGER DEFAULT 5,
    similarity_threshold FLOAT DEFAULT 0.65
)
RETURNS TABLE (
    id UUID,
    content TEXT,
    category TEXT,
    similarity FLOAT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
    SELECT
        um.id,
        um.content,
        um.category,
        1 - (um.embedding OPERATOR(extensions.<=>) query_embedding) AS similarity
    FROM public.user_memories um
    WHERE um.user_id = (select auth.uid())
      AND um.embedding IS NOT NULL
      AND 1 - (um.embedding OPERATOR(extensions.<=>) query_embedding) >= similarity_threshold
    ORDER BY um.embedding OPERATOR(extensions.<=>) query_embedding
    LIMIT match_count;
$$;

CREATE OR REPLACE FUNCTION public.match_document_chunks(
    query_embedding extensions.vector(1536),
    match_count INTEGER DEFAULT 6,
    similarity_threshold FLOAT DEFAULT 0.60,
    filter_document_id UUID DEFAULT NULL
)
RETURNS TABLE (
    id UUID,
    document_id UUID,
    document_name TEXT,
    page INTEGER,
    text TEXT,
    similarity FLOAT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
    SELECT
        dc.id,
        dc.document_id,
        d.name AS document_name,
        dc.page,
        dc.text,
        1 - (dc.embedding OPERATOR(extensions.<=>) query_embedding) AS similarity
    FROM public.document_chunks dc
    JOIN public.documents d ON d.id = dc.document_id
    WHERE dc.user_id = (select auth.uid())
      AND d.user_id = (select auth.uid())
      AND d.status = 'ready'
      AND dc.embedding IS NOT NULL
      AND (filter_document_id IS NULL OR dc.document_id = filter_document_id)
      AND 1 - (dc.embedding OPERATOR(extensions.<=>) query_embedding) >= similarity_threshold
    ORDER BY dc.embedding OPERATOR(extensions.<=>) query_embedding
    LIMIT match_count;
$$;
