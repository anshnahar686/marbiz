-- ============================================================
-- Production helper — paste into Supabase Dashboard → SQL Editor.
-- Mirrors supabase/migrations/028_ai_lead_capture.sql. Idempotent.
--
-- Apply this BEFORE deploying the AI lead-capture code. If it is
-- skipped, saving AI settings that use lead capture fails and
-- auto-created deals can never be marked as AI-created.
-- ============================================================

ALTER TABLE public.ai_settings
  ADD COLUMN IF NOT EXISTS lead_creation_enabled BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.ai_settings
  ADD COLUMN IF NOT EXISTS lead_pipeline_id UUID
    REFERENCES public.pipelines(id) ON DELETE SET NULL;

ALTER TABLE public.ai_settings
  ADD COLUMN IF NOT EXISTS lead_stage_id UUID
    REFERENCES public.pipeline_stages(id) ON DELETE SET NULL;

ALTER TABLE public.ai_settings
  ADD COLUMN IF NOT EXISTS lead_default_value NUMERIC(12, 2) NOT NULL DEFAULT 0;

ALTER TABLE public.ai_settings
  ADD COLUMN IF NOT EXISTS lead_currency TEXT NOT NULL DEFAULT 'INR';

ALTER TABLE public.deals
  ADD COLUMN IF NOT EXISTS ai_created BOOLEAN NOT NULL DEFAULT FALSE;

CREATE UNIQUE INDEX IF NOT EXISTS idx_deals_one_open_ai_lead
  ON public.deals(user_id, contact_id)
  WHERE status = 'open' AND ai_created = TRUE AND contact_id IS NOT NULL;

ALTER TABLE public.ai_reply_logs
  ADD COLUMN IF NOT EXISTS action TEXT NOT NULL DEFAULT 'reply';

ALTER TABLE public.ai_reply_logs
  ADD COLUMN IF NOT EXISTS metadata JSONB;

CREATE INDEX IF NOT EXISTS idx_ai_reply_logs_user_action_created
  ON public.ai_reply_logs(user_id, action, created_at DESC);
