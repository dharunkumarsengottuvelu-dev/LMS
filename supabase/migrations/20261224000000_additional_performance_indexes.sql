-- ============================================================
-- SENSILEARN LMS — Additional Performance Indexes Migration
-- Migration: 20261224000000_additional_performance_indexes.sql
-- Non-duplicate indexes for Admin Dashboard trends, Activity Feed,
-- and Batch Membership lookups (safe if any table is absent).
-- ============================================================

DO $$
BEGIN
  -- 1. Enrollments: 7-day enrollment trend window on Admin Dashboard
  IF to_regclass('public.enrollments') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_enrollments_enrolled_at_desc
      ON enrollments (enrolled_at DESC);
  END IF;

  -- 2. Activity Logs: Global recent activity feed on Admin Dashboard
  IF to_regclass('public.activity_logs') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_activity_logs_created_at_desc
      ON activity_logs (created_at DESC);
  END IF;

  -- 3. Batch Members: Fast user-to-batch membership resolution
  IF to_regclass('public.batch_members') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_batch_members_user_batch
      ON batch_members (user_id, batch_id);
  END IF;
END $$;
