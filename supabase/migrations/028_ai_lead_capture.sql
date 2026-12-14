-- ============================================================
-- 028 — AI lead capture
--
-- Lets the AI agent create a pipeline deal ("lead") after a
-- conversation shows genuine buying intent.
--
--   * ai_settings gains the target pipeline/stage + defaults.
--   * deals gains `ai_created` so auto-created leads can be told
--     apart from manual ones (and deduped at the DB level).
--   * ai_reply_logs gains `action` / `metadata` so lead capture
--     shows up in the activity panel.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

-- ============================================================
-- AI_SETTINGS — lead capture configuration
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

-- ============================================================
-- DEALS — mark leads created by the AI assistant
-- ============================================================
ALTER TABLE public.deals
  ADD COLUMN IF NOT EXISTS ai_created BOOLEAN NOT NULL DEFAULT FALSE;

-- At most one open AI-created lead per contact. The application also
-- checks/updates an existing open deal first; this index closes the
-- race when two webhook deliveries are processed concurrently.
CREATE UNIQUE INDEX IF NOT EXISTS idx_deals_one_open_ai_lead
  ON public.deals(user_id, contact_id)
  WHERE status = 'open' AND ai_created = TRUE AND contact_id IS NOT NULL;

-- ============================================================
-- AI_REPLY_LOGS — distinguish replies from lead actions
-- ============================================================
ALTER TABLE public.ai_reply_logs
  ADD COLUMN IF NOT EXISTS action TEXT NOT NULL DEFAULT 'reply';

ALTER TABLE public.ai_reply_logs
  ADD COLUMN IF NOT EXISTS metadata JSONB;

CREATE INDEX IF NOT EXISTS idx_ai_reply_logs_user_action_created
  ON public.ai_reply_logs(user_id, action, created_at DESC);
