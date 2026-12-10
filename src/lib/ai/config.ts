import type { AiProvider, AiSettings } from '@/types';
import { createAdminClient } from '@/lib/supabase/admin';
import { decrypt, encrypt } from '@/lib/whatsapp/encryption';
import { isAiProvider, getProviderPreset } from './presets';
import type { ResolvedAiSettings } from './types';

export const DEFAULT_HANDOFF_KEYWORDS = [
  'human',
  'agent',
  'representative',
  'customer service',
  'talk to a person',
  'real person',
];

export const DEFAULT_AI_SETTINGS: AiSettings = {
  is_enabled: false,
  provider: 'openai',
  model: 'gpt-4o-mini',
  base_url: null,
  system_prompt: '',
  knowledge_base: '',
  tone: 'friendly',
  reply_delay_ms: 0,
  max_replies_per_conversation_hour: 10,
  daily_reply_cap: 200,
  handoff_keywords: DEFAULT_HANDOFF_KEYWORDS,
  handoff_message: null,
  pause_on_human_reply: true,
  has_api_key: false,
};

/** Supabase/Postgres "relation does not exist" — migration not applied yet. */
export function isMissingRelationError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = String((error as { code?: unknown }).code ?? '');
  if (code === 'PGRST205' || code === '42P01') return true;
  const message = String((error as { message?: unknown }).message ?? '');
  return (
    message.includes('does not exist') ||
    message.includes('Could not find the table')
  );
}

function toTrimmedOrNull(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLength);
}

function clampInt(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function normalizeKeywords(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const keyword = item.trim().toLowerCase();
    if (!keyword || seen.has(keyword)) continue;
    seen.add(keyword);
    out.push(keyword.slice(0, 80));
    if (out.length >= 40) break;
  }
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AiSettingsRow = any;

function rowToResolved(row: AiSettingsRow): ResolvedAiSettings {
  const provider: AiProvider = isAiProvider(row.provider)
    ? row.provider
    : 'openai';
  let apiKey: string | null = null;
  if (row.api_key) {
    try {
      apiKey = decrypt(row.api_key);
    } catch (err) {
      console.error(
        '[ai] failed to decrypt api_key for user',
        row.user_id,
        err instanceof Error ? err.message : err,
      );
    }
  }
  const preset = getProviderPreset(provider);
  return {
    userId: row.user_id,
    isEnabled: !!row.is_enabled,
    provider,
    apiKey,
    model: (row.model || preset.defaultModel).toString(),
    baseUrl: row.base_url ? String(row.base_url) : null,
    systemPrompt: row.system_prompt ? String(row.system_prompt) : '',
    knowledgeBase: row.knowledge_base ? String(row.knowledge_base) : '',
    tone: row.tone ? String(row.tone) : 'friendly',
    replyDelayMs: clampInt(row.reply_delay_ms, 0, 0, 10_000),
    maxRepliesPerConversationHour: clampInt(
      row.max_replies_per_conversation_hour,
      10,
      1,
      1_000,
    ),
    dailyReplyCap: clampInt(row.daily_reply_cap, 200, 1, 100_000),
    handoffKeywords: Array.isArray(row.handoff_keywords)
      ? row.handoff_keywords.map((k: unknown) => String(k).toLowerCase())
      : DEFAULT_HANDOFF_KEYWORDS,
    handoffMessage: row.handoff_message ? String(row.handoff_message) : null,
    pauseOnHumanReply: row.pause_on_human_reply !== false,
  };
}

function rowToPublic(row: AiSettingsRow): AiSettings {
  const resolved = rowToResolved(row);
  return {
    id: row.id,
    user_id: row.user_id,
    is_enabled: resolved.isEnabled,
    provider: resolved.provider,
    model: resolved.model,
    base_url: resolved.baseUrl,
    system_prompt: resolved.systemPrompt,
    knowledge_base: resolved.knowledgeBase,
    tone: resolved.tone,
    reply_delay_ms: resolved.replyDelayMs,
    max_replies_per_conversation_hour:
      resolved.maxRepliesPerConversationHour,
    daily_reply_cap: resolved.dailyReplyCap,
    handoff_keywords: resolved.handoffKeywords,
    handoff_message: resolved.handoffMessage,
    pause_on_human_reply: resolved.pauseOnHumanReply,
    has_api_key: !!row.api_key,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * Load decrypted settings for the reply pipeline. Returns `null` when the
 * account has never configured AI (or the migration is not applied yet).
 */
export async function loadAiSettings(
  userId: string,
): Promise<ResolvedAiSettings | null> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from('ai_settings')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle();

  if (error) {
    if (isMissingRelationError(error)) return null;
    throw error;
  }
  if (!data) return null;
  return rowToResolved(data);
}

/** Public (key-free) settings for the settings UI. */
export async function loadPublicAiSettings(userId: string): Promise<AiSettings> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from('ai_settings')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle();

  if (error) {
    if (isMissingRelationError(error)) return { ...DEFAULT_AI_SETTINGS };
    throw error;
  }
  if (!data) return { ...DEFAULT_AI_SETTINGS };
  return rowToPublic(data);
}

export interface SaveAiSettingsInput {
  is_enabled?: unknown;
  provider?: unknown;
  model?: unknown;
  base_url?: unknown;
  system_prompt?: unknown;
  knowledge_base?: unknown;
  tone?: unknown;
  reply_delay_ms?: unknown;
  max_replies_per_conversation_hour?: unknown;
  daily_reply_cap?: unknown;
  handoff_keywords?: unknown;
  handoff_message?: unknown;
  pause_on_human_reply?: unknown;
  /**
   * Omit to preserve the stored key. `null` or '' clears it. Any other
   * string is encrypted and saved.
   */
  api_key?: unknown;
}

export async function saveAiSettings(
  userId: string,
  input: SaveAiSettingsInput,
): Promise<AiSettings> {
  const admin = createAdminClient();
  const now = new Date().toISOString();
  const update: Record<string, unknown> = { updated_at: now };

  if ('is_enabled' in input) update.is_enabled = !!input.is_enabled;

  if ('provider' in input) {
    if (!isAiProvider(input.provider)) {
      throw new Error('Unsupported AI provider');
    }
    update.provider = input.provider;
    // Reset the model to the provider default only when the caller did
    // not pin one explicitly.
    if (!('model' in input)) {
      update.model = getProviderPreset(input.provider).defaultModel;
    }
  }

  if ('model' in input) {
    const model = toTrimmedOrNull(input.model, 200);
    if (!model) throw new Error('Model is required');
    update.model = model;
  }

  if ('base_url' in input) {
    const baseUrl = toTrimmedOrNull(input.base_url, 500);
    if (baseUrl && !/^https?:\/\//i.test(baseUrl)) {
      throw new Error('Base URL must start with http:// or https://');
    }
    update.base_url = baseUrl;
  }

  if ('system_prompt' in input) {
    update.system_prompt = toTrimmedOrNull(input.system_prompt, 20_000);
  }
  if ('knowledge_base' in input) {
    update.knowledge_base = toTrimmedOrNull(input.knowledge_base, 60_000);
  }
  if ('tone' in input) {
    const tone = toTrimmedOrNull(input.tone, 40) ?? 'friendly';
    update.tone = tone;
  }
  if ('reply_delay_ms' in input) {
    update.reply_delay_ms = clampInt(input.reply_delay_ms, 0, 0, 10_000);
  }
  if ('max_replies_per_conversation_hour' in input) {
    update.max_replies_per_conversation_hour = clampInt(
      input.max_replies_per_conversation_hour,
      10,
      1,
      1_000,
    );
  }
  if ('daily_reply_cap' in input) {
    update.daily_reply_cap = clampInt(input.daily_reply_cap, 200, 1, 100_000);
  }
  if ('handoff_keywords' in input) {
    update.handoff_keywords = normalizeKeywords(input.handoff_keywords);
  }
  if ('handoff_message' in input) {
    update.handoff_message = toTrimmedOrNull(input.handoff_message, 4_000);
  }
  if ('pause_on_human_reply' in input) {
    update.pause_on_human_reply = !!input.pause_on_human_reply;
  }

  if ('api_key' in input) {
    const raw = input.api_key;
    if (raw === null || raw === '') {
      update.api_key = null;
    } else if (typeof raw === 'string') {
      const trimmed = raw.trim();
      update.api_key = trimmed ? encrypt(trimmed) : null;
    } else {
      throw new Error('api_key must be a string, null, or omitted');
    }
  }

  const { data: existing, error: findError } = await admin
    .from('ai_settings')
    .select('id')
    .eq('user_id', userId)
    .maybeSingle();

  if (findError) {
    if (isMissingRelationError(findError)) {
      throw new Error(
        'AI settings table is missing. Apply migration 027_ai_agent.sql in Supabase, then try again.',
      );
    }
    throw findError;
  }

  if (existing) {
    const { error } = await admin
      .from('ai_settings')
      .update(update)
      .eq('user_id', userId);
    if (error) throw error;
  } else {
    const preset = getProviderPreset(update.provider ?? 'openai');
    const { error } = await admin.from('ai_settings').insert({
      user_id: userId,
      is_enabled: false,
      provider: preset.id,
      model: preset.defaultModel,
      tone: 'friendly',
      reply_delay_ms: 0,
      max_replies_per_conversation_hour: 10,
      daily_reply_cap: 200,
      handoff_keywords: DEFAULT_HANDOFF_KEYWORDS,
      pause_on_human_reply: true,
      ...update,
    });
    if (error) throw error;
  }

  return loadPublicAiSettings(userId);
}
