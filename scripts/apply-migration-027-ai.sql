-- ============================================================
-- Production helper — paste into Supabase Dashboard → SQL Editor.
-- Mirrors supabase/migrations/027_ai_agent.sql. Idempotent.
--
-- Apply this BEFORE deploying the AI agent code. If it is skipped,
-- inbound AI replies cannot persist their ai_generated flag or read
-- per-conversation state, and every AI attempt will log a schema
-- error.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.ai_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  is_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  provider TEXT NOT NULL DEFAULT 'openai'
    CHECK (provider IN ('openai', 'anthropic', 'gemini', 'openrouter', 'groq', 'custom')),
  api_key TEXT,
  model TEXT NOT NULL DEFAULT 'gpt-4o-mini',
  base_url TEXT,
  system_prompt TEXT,
  knowledge_base TEXT,
  tone TEXT DEFAULT 'friendly',
  reply_delay_ms INTEGER NOT NULL DEFAULT 0,
  max_replies_per_conversation_hour INTEGER NOT NULL DEFAULT 10,
  daily_reply_cap INTEGER NOT NULL DEFAULT 200,
  handoff_keywords TEXT[] NOT NULL DEFAULT ARRAY[
    'human', 'agent', 'representative', 'customer service', 'talk to a person', 'real person'
  ],
  handoff_message TEXT,
  pause_on_human_reply BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(user_id)
);

CREATE INDEX IF NOT EXISTS idx_ai_settings_user_id ON public.ai_settings(user_id);

ALTER TABLE public.ai_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users can view own ai settings" ON public.ai_settings;
DROP POLICY IF EXISTS "Users can manage own ai settings" ON public.ai_settings;
CREATE POLICY "Users can view own ai settings" ON public.ai_settings
  FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users can manage own ai settings" ON public.ai_settings
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE TABLE IF NOT EXISTS public.ai_reply_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  conversation_id UUID REFERENCES public.conversations(id) ON DELETE SET NULL,
  contact_id UUID REFERENCES public.contacts(id) ON DELETE SET NULL,
  inbound_message_id UUID REFERENCES public.messages(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN ('success', 'failed', 'skipped')),
  provider TEXT,
  model TEXT,
  tokens_in INTEGER,
  tokens_out INTEGER,
  latency_ms INTEGER,
  error TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_reply_logs_user_created
  ON public.ai_reply_logs(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_reply_logs_conversation_created
  ON public.ai_reply_logs(conversation_id, created_at DESC);

ALTER TABLE public.ai_reply_logs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users can view own ai reply logs" ON public.ai_reply_logs;
DROP POLICY IF EXISTS "Service role can insert ai reply logs" ON public.ai_reply_logs;
CREATE POLICY "Users can view own ai reply logs" ON public.ai_reply_logs
  FOR SELECT USING (auth.uid() = user_id);

ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS ai_paused BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS ai_last_reply_at TIMESTAMPTZ;
ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS ai_last_reply_to_message_id TEXT;

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS ai_generated BOOLEAN NOT NULL DEFAULT FALSE;
