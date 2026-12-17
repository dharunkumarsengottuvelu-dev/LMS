-- ============================================================================
-- SensiLearn LMS — Question & Option Image Support + Theory Type (Additive)
-- Non-destructive, idempotent migration preserving all existing tables & rows.
-- ============================================================================

-- 1. Provision public Supabase Storage bucket for question & option diagrams
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'question-images',
  'question-images',
  true,
  5242880,
  ARRAY['image/png', 'image/jpeg', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- 2. Storage Object RLS Policies for 'question-images' bucket
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
      AND policyname = 'question_images_public_read'
  ) THEN
    CREATE POLICY question_images_public_read
      ON storage.objects FOR SELECT
      TO public
      USING (bucket_id = 'question-images');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
      AND policyname = 'question_images_service_write'
  ) THEN
    CREATE POLICY question_images_service_write
      ON storage.objects FOR ALL
      TO service_role
      USING (bucket_id = 'question-images')
      WITH CHECK (bucket_id = 'question-images');
  END IF;
END $$;

-- 3. Safely extend question_type enum (if enum exists in schema) with 'theory'
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public' AND t.typname = 'question_type'
  ) THEN
    ALTER TYPE public.question_type ADD VALUE IF NOT EXISTS 'theory';
  END IF;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- 4. Safely add optional image columns to public.questions (preserving existing records)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'questions'
  ) THEN
    ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS image_url TEXT;
    ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS images JSONB DEFAULT '[]'::jsonb;
  END IF;
END $$;

-- 5. Safely allow 'msq' and 'theory' in public.test_questions.type if that table exists
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'test_questions'
  ) THEN
    ALTER TABLE public.test_questions DROP CONSTRAINT IF EXISTS test_questions_type_check;
    ALTER TABLE public.test_questions
      ADD CONSTRAINT test_questions_type_check CHECK (type IN ('mcq', 'msq', 'coding', 'theory'));
  END IF;
END $$;
