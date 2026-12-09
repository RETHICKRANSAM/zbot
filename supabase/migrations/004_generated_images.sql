-- ============================================================================
-- Z Chatbot — Generated & Edited Images Schema, Storage Bucket, and RLS
-- ============================================================================

-- 1. Metadata table for generated, uploaded-source, and edited images
CREATE TABLE IF NOT EXISTS public.generated_images (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    conversation_id UUID REFERENCES public.conversations(id) ON DELETE SET NULL,
    parent_image_id UUID REFERENCES public.generated_images(id) ON DELETE SET NULL,
    original_image_id UUID REFERENCES public.generated_images(id) ON DELETE SET NULL,
    prompt TEXT NOT NULL,
    model TEXT NOT NULL,
    image_type TEXT NOT NULL CHECK (image_type IN ('generated', 'uploaded', 'edited')),
    aspect_ratio TEXT NOT NULL DEFAULT '1:1',
    mime_type TEXT NOT NULL DEFAULT 'image/png',
    storage_path TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

-- Indexes on ownership, sorting, and all foreign keys for fast RLS & cascades
CREATE INDEX IF NOT EXISTS idx_generated_images_user_created
    ON public.generated_images (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_generated_images_conversation_id
    ON public.generated_images (conversation_id);

CREATE INDEX IF NOT EXISTS idx_generated_images_parent_id
    ON public.generated_images (parent_image_id);

CREATE INDEX IF NOT EXISTS idx_generated_images_original_id
    ON public.generated_images (original_image_id);

DROP TRIGGER IF EXISTS trg_generated_images_updated_at ON public.generated_images;
CREATE TRIGGER trg_generated_images_updated_at
    BEFORE UPDATE ON public.generated_images
    FOR EACH ROW
    EXECUTE FUNCTION public.set_updated_at();

-- Expose table cleanly to authenticated API callers while enforcing RLS
GRANT SELECT, INSERT, UPDATE, DELETE ON public.generated_images TO authenticated;

ALTER TABLE public.generated_images ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS generated_images_select_own ON public.generated_images;
CREATE POLICY generated_images_select_own ON public.generated_images
    FOR SELECT TO authenticated
    USING ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS generated_images_insert_own ON public.generated_images;
CREATE POLICY generated_images_insert_own ON public.generated_images
    FOR INSERT TO authenticated
    WITH CHECK (
        (select auth.uid()) = user_id
        AND (
            conversation_id IS NULL
            OR EXISTS (
                SELECT 1 FROM public.conversations c
                WHERE c.id = generated_images.conversation_id AND c.user_id = (select auth.uid())
            )
        )
    );

DROP POLICY IF EXISTS generated_images_update_own ON public.generated_images;
CREATE POLICY generated_images_update_own ON public.generated_images
    FOR UPDATE TO authenticated
    USING ((select auth.uid()) = user_id)
    WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS generated_images_delete_own ON public.generated_images;
CREATE POLICY generated_images_delete_own ON public.generated_images
    FOR DELETE TO authenticated
    USING ((select auth.uid()) = user_id);

-- 2. Private Supabase Storage bucket `z-generated-images`
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
    'z-generated-images',
    'z-generated-images',
    false,
    15728640,
    ARRAY['image/png', 'image/jpeg', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
    public = false,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "Users can read own generated images" ON storage.objects;
CREATE POLICY "Users can read own generated images"
    ON storage.objects FOR SELECT TO authenticated
    USING (
        bucket_id = 'z-generated-images'
        AND (select auth.uid())::text = (storage.foldername(name))[1]
    );

DROP POLICY IF EXISTS "Users can upload own generated images" ON storage.objects;
CREATE POLICY "Users can upload own generated images"
    ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (
        bucket_id = 'z-generated-images'
        AND (select auth.uid())::text = (storage.foldername(name))[1]
    );

DROP POLICY IF EXISTS "Users can update own generated images" ON storage.objects;
CREATE POLICY "Users can update own generated images"
    ON storage.objects FOR UPDATE TO authenticated
    USING (
        bucket_id = 'z-generated-images'
        AND (select auth.uid())::text = (storage.foldername(name))[1]
    )
    WITH CHECK (
        bucket_id = 'z-generated-images'
        AND (select auth.uid())::text = (storage.foldername(name))[1]
    );

DROP POLICY IF EXISTS "Users can delete own generated images" ON storage.objects;
CREATE POLICY "Users can delete own generated images"
    ON storage.objects FOR DELETE TO authenticated
    USING (
        bucket_id = 'z-generated-images'
        AND (select auth.uid())::text = (storage.foldername(name))[1]
    );
