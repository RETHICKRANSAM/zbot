-- ============================================================================
-- Z Chatbot — Additive RLS & Function Execution Hardening (Migration 005)
-- Safe, idempotent, and backwards-compatible. Do NOT revoke authenticated access.
-- ============================================================================

-- 1. Revoke RPC execution on public.rls_auto_enable() if present in this DB
DO $$
BEGIN
    IF to_regprocedure('public.rls_auto_enable()') IS NOT NULL THEN
        REVOKE ALL ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;
    END IF;
END;
$$;

-- 2. Explicitly revoke direct table privileges from anon on public.generated_images
--    (mirrors 001_initial_schema.sql revokes across all other public tables)
DO $$
BEGIN
    IF to_regclass('public.generated_images') IS NOT NULL THEN
        REVOKE ALL ON public.generated_images FROM anon;
    END IF;
END;
$$;

-- 3. Harden public.generated_images INSERT and UPDATE policies to verify parent FK ownership
--    (conversation_id, parent_image_id, original_image_id) for the calling user.
DO $$
BEGIN
    IF to_regclass('public.generated_images') IS NOT NULL THEN
        DROP POLICY IF EXISTS generated_images_insert_own ON public.generated_images;
        CREATE POLICY generated_images_insert_own ON public.generated_images
            FOR INSERT TO authenticated
            WITH CHECK (
                (select auth.uid()) = user_id
                AND (
                    conversation_id IS NULL
                    OR EXISTS (
                        SELECT 1 FROM public.conversations c
                        WHERE c.id = generated_images.conversation_id
                          AND c.user_id = (select auth.uid())
                    )
                )
                AND (
                    parent_image_id IS NULL
                    OR EXISTS (
                        SELECT 1 FROM public.generated_images p
                        WHERE p.id = generated_images.parent_image_id
                          AND p.user_id = (select auth.uid())
                    )
                )
                AND (
                    original_image_id IS NULL
                    OR EXISTS (
                        SELECT 1 FROM public.generated_images o
                        WHERE o.id = generated_images.original_image_id
                          AND o.user_id = (select auth.uid())
                    )
                )
            );

        DROP POLICY IF EXISTS generated_images_update_own ON public.generated_images;
        CREATE POLICY generated_images_update_own ON public.generated_images
            FOR UPDATE TO authenticated
            USING ((select auth.uid()) = user_id)
            WITH CHECK (
                (select auth.uid()) = user_id
                AND (
                    conversation_id IS NULL
                    OR EXISTS (
                        SELECT 1 FROM public.conversations c
                        WHERE c.id = generated_images.conversation_id
                          AND c.user_id = (select auth.uid())
                    )
                )
                AND (
                    parent_image_id IS NULL
                    OR EXISTS (
                        SELECT 1 FROM public.generated_images p
                        WHERE p.id = generated_images.parent_image_id
                          AND p.user_id = (select auth.uid())
                    )
                )
                AND (
                    original_image_id IS NULL
                    OR EXISTS (
                        SELECT 1 FROM public.generated_images o
                        WHERE o.id = generated_images.original_image_id
                          AND o.user_id = (select auth.uid())
                    )
                )
            );
    END IF;
END;
$$;

-- 4. Harden public.feedback UPDATE policy to re-check parent message FK ownership
DO $$
BEGIN
    IF to_regclass('public.feedback') IS NOT NULL THEN
        DROP POLICY IF EXISTS feedback_update_own ON public.feedback;
        CREATE POLICY feedback_update_own ON public.feedback
            FOR UPDATE TO authenticated
            USING ((select auth.uid()) = user_id)
            WITH CHECK (
                (select auth.uid()) = user_id
                AND EXISTS (
                    SELECT 1 FROM public.messages m
                    WHERE m.id = feedback.message_id
                      AND m.user_id = (select auth.uid())
                )
            );
    END IF;
END;
$$;
