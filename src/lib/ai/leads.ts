import { createAdminClient } from '@/lib/supabase/admin';
import { LEAD_CURRENCIES } from './presets';
import { logAiReply } from './logging';
import { callAiProvider } from './providers';
import type { AiPromptHistoryRow, ResolvedAiSettings } from './types';

const MAX_TRANSCRIPT_MESSAGES = 20;
const MAX_MESSAGE_CHARS = 800;
const MAX_SUMMARY_CHARS = 600;
const MAX_NOTES_CHARS = 4_000;

export interface LeadDetection {
  isLead: boolean;
  summary: string;
  value: number | null;
  currency: string | null;
}

export interface LeadTarget {
  pipelineId: string;
  stageId: string;
}

export interface LeadCaptureInput {
  userId: string;
  contactId: string;
  conversationId: string;
  settings: ResolvedAiSettings;
  history: AiPromptHistoryRow[];
  contactName?: string | null;
  inboundText: string;
  assistantReply?: string | null;
}

export interface HandoffLeadInput {
  userId: string;
  contactId: string;
  conversationId: string;
  settings: ResolvedAiSettings;
  contactName?: string | null;
  inboundText: string;
}

export interface AiLeadResult {
  action: 'created' | 'updated';
  dealId: string;
}

function truncate(value: string, max: number): string {
  const trimmed = (value ?? '').trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}

/**
 * System prompt for the lead classifier. Kept deliberately strict: false
 * positives (junk deals) are worse than the occasional missed lead.
 */
export function buildLeadClassifierPrompt(
  settings: Pick<ResolvedAiSettings, 'systemPrompt'>,
): string {
  const business =
    truncate(settings.systemPrompt, 2_500) ||
    '(No business description provided.)';

  return [
    'You are a strict lead-qualification classifier for a WhatsApp business conversation.',
    'Decide whether the CUSTOMER has shown genuine intent to buy or book something from this business.',
    '',
    'BUSINESS INFO',
    business,
    '',
    'Return ONLY a single minified JSON object with this exact shape:',
    '{"is_lead":boolean,"summary":string,"value":number|null,"currency":string|null}',
    '',
    'Rules:',
    '- is_lead = true only when the customer is actively interested in a product or service, asks for a price/quote/availability/booking/delivery, shares a requirement, or gives order/contact details.',
    '- is_lead = false for greetings, small talk, spam, wrong numbers, complaints about an existing order, support issues, or vague/emoji-only messages.',
    '- summary: 1-2 short sentences in the third person describing what the customer wants and any timeline or budget. No quotes, no markdown.',
    '- value: the customer budget or quoted amount if explicitly mentioned, as a number only. Otherwise null. Never invent a number.',
    '- currency: ISO code (INR, USD, EUR, GBP) when a budget is mentioned, otherwise null.',
    '- Do not include any text outside the JSON object.',
  ].join('\n');
}

function buildTranscript(
  history: AiPromptHistoryRow[],
  inboundText: string,
  assistantReply?: string | null,
): string {
  const lines: string[] = [];

  for (const row of history.slice(-MAX_TRANSCRIPT_MESSAGES)) {
    const text = truncate(row.content_text ?? '', MAX_MESSAGE_CHARS);
    if (!text) continue;
    if (text.startsWith('[Unsupported message type')) continue;
    if (text === '[Interactive reply]') continue;
    const speaker = row.sender_type === 'customer' ? 'Customer' : 'Business';
    lines.push(`${speaker}: ${text}`);
  }

  const inbound = truncate(inboundText, MAX_MESSAGE_CHARS);
  if (inbound) {
    const last = lines[lines.length - 1];
    const alreadyLast =
      last?.startsWith('Customer:') && last.includes(inbound.slice(0, 80));
    if (!alreadyLast) lines.push(`Customer: ${inbound}`);
  }

  const reply = truncate(assistantReply ?? '', MAX_MESSAGE_CHARS);
  if (reply) {
    const last = lines[lines.length - 1];
    if (!(last?.startsWith('Business:') && last.includes(reply.slice(0, 80)))) {
      lines.push(`Business: ${reply}`);
    }
  }

  return lines.join('\n');
}

/**
 * Parse the classifier's JSON response. Defensive by design — models
 * sometimes wrap JSON in fences or add a sentence before/after it.
 */
export function parseLeadJson(raw: string): LeadDetection {
  const empty: LeadDetection = {
    isLead: false,
    summary: '',
    value: null,
    currency: null,
  };

  let text = (raw ?? '').trim();
  if (!text) return empty;

  text = text.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return empty;

  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return empty;
  }
  if (!parsed || typeof parsed !== 'object') return empty;

  const obj = parsed as Record<string, unknown>;
  const flag = obj.is_lead ?? obj.isLead ?? obj.lead;
  const isLead = flag === true || flag === 'true' || flag === 1;

  const summary =
    typeof obj.summary === 'string'
      ? truncate(obj.summary, MAX_SUMMARY_CHARS)
      : '';

  let value: number | null = null;
  const valueRaw = obj.value ?? obj.budget ?? obj.amount;
  const valueNum =
    typeof valueRaw === 'number' ? valueRaw : Number(valueRaw);
  if (Number.isFinite(valueNum) && valueNum > 0) {
    value = Math.round(valueNum * 100) / 100;
  }

  let currency: string | null = null;
  const currencyRaw =
    typeof obj.currency === 'string' ? obj.currency.trim().toUpperCase() : '';
  if ((LEAD_CURRENCIES as readonly string[]).includes(currencyRaw)) {
    currency = currencyRaw;
  }

  if (!isLead) return empty;
  return { isLead: true, summary, value, currency };
}

async function detectLead(
  input: LeadCaptureInput,
): Promise<LeadDetection | null> {
  const transcript = buildTranscript(
    input.history,
    input.inboundText,
    input.assistantReply,
  );
  if (!transcript.trim()) return null;

  try {
    const completion = await callAiProvider({
      provider: input.settings.provider,
      apiKey: input.settings.apiKey ?? '',
      model: input.settings.model,
      baseUrl: input.settings.baseUrl,
      system: buildLeadClassifierPrompt(input.settings),
      history: [
        {
          role: 'user',
          content: `CONVERSATION\n${transcript}\n\nClassify this conversation now.`,
        },
      ],
      temperature: 0.1,
      maxTokens: 300,
    });
    return parseLeadJson(completion.text);
  } catch (err) {
    console.error(
      '[ai/leads] classifier failed:',
      err instanceof Error ? err.message : err,
    );
    return null;
  }
}

/** Null unless lead capture is enabled and a target has been chosen. */
export function resolveLeadTarget(
  settings: ResolvedAiSettings,
): LeadTarget | null {
  if (!settings.leadCreationEnabled) return null;
  if (!settings.leadPipelineId || !settings.leadStageId) return null;
  return { pipelineId: settings.leadPipelineId, stageId: settings.leadStageId };
}

function introLine(): string {
  return 'Auto-created from WhatsApp by the AI assistant.';
}

function buildLeadNotes(summary: string): string {
  const clean = truncate(summary, MAX_SUMMARY_CHARS);
  const body = clean ? `${introLine()}\n\n${clean}` : introLine();
  return body.slice(0, MAX_NOTES_CHARS);
}

function appendSummary(notes: string | null, summary: string): string {
  const clean = truncate(summary, MAX_SUMMARY_CHARS);
  if (!clean) return notes ?? '';
  if ((notes ?? '').includes(clean)) return notes ?? '';

  const stamp = new Date().toISOString().slice(0, 10);
  const line = `[AI · ${stamp}] ${clean}`;
  const next = notes ? `${notes}\n\n${line}` : line;
  // Keep the most recent notes if the field grows too large.
  return next.length > MAX_NOTES_CHARS
    ? next.slice(next.length - MAX_NOTES_CHARS)
    : next;
}

async function appendToExistingDeal(
  admin: ReturnType<typeof createAdminClient>,
  existing: { id: string; notes: string | null; value: number | string | null },
  summary: string,
  detectedValue: number | null,
  currency: string,
): Promise<AiLeadResult | null> {
  const updates: Record<string, unknown> = {};

  const nextNotes = appendSummary(existing.notes, summary);
  if (nextNotes && nextNotes !== (existing.notes ?? '')) {
    updates.notes = nextNotes;
  }

  const currentValue = Number(existing.value ?? 0);
  if (
    (!Number.isFinite(currentValue) || currentValue <= 0) &&
    typeof detectedValue === 'number' &&
    detectedValue > 0
  ) {
    updates.value = detectedValue;
    updates.currency = currency;
  }

  if (Object.keys(updates).length > 0) {
    updates.updated_at = new Date().toISOString();
    const { error } = await admin
      .from('deals')
      .update(updates)
      .eq('id', existing.id);
    if (error) {
      console.error('[ai/leads] deal update failed:', error.message);
      return null;
    }
  }

  return { action: 'updated', dealId: existing.id };
}

/**
 * Create or update the lead for a contact. Never throws; returns null on
 * any failure so the webhook can keep moving.
 */
export async function createOrUpdateAiLead(input: {
  userId: string;
  contactId: string;
  conversationId: string;
  contactName?: string | null;
  target: LeadTarget;
  summary: string;
  value?: number | null;
  currency?: string | null;
  defaultCurrency: string;
  defaultValue: number;
}): Promise<AiLeadResult | null> {
  try {
    const admin = createAdminClient();

    // Guard against a stale/foreign target — RLS is bypassed here, so we
    // verify ownership explicitly before writing.
    const { data: pipeline, error: pipelineError } = await admin
      .from('pipelines')
      .select('id')
      .eq('id', input.target.pipelineId)
      .eq('user_id', input.userId)
      .maybeSingle();
    if (pipelineError) {
      console.error('[ai/leads] pipeline lookup failed:', pipelineError.message);
      return null;
    }
    if (!pipeline) {
      console.warn('[ai/leads] target pipeline not found for user', input.userId);
      return null;
    }

    const { data: stage, error: stageError } = await admin
      .from('pipeline_stages')
      .select('id')
      .eq('id', input.target.stageId)
      .eq('pipeline_id', input.target.pipelineId)
      .maybeSingle();
    if (stageError) {
      console.error('[ai/leads] stage lookup failed:', stageError.message);
      return null;
    }
    if (!stage) {
      console.warn('[ai/leads] target stage not found in pipeline', input.target.pipelineId);
      return null;
    }

    const summary = truncate(input.summary, MAX_SUMMARY_CHARS);
    const currency =
      typeof input.currency === 'string' &&
      (LEAD_CURRENCIES as readonly string[]).includes(input.currency)
        ? input.currency
        : input.defaultCurrency;
    // `deals.value` is NUMERIC(12,2); clamp so a wild model answer can
    // never fail the insert.
    const maxDealValue = 9_999_999_999.99;
    const detectedValue =
      typeof input.value === 'number' &&
      Number.isFinite(input.value) &&
      input.value > 0
        ? Math.min(maxDealValue, Math.round(input.value * 100) / 100)
        : null;
    const value = Math.min(
      maxDealValue,
      detectedValue ?? Math.max(0, input.defaultValue),
    );

    const { data: existing, error: findError } = await admin
      .from('deals')
      .select('id, notes, value')
      .eq('user_id', input.userId)
      .eq('contact_id', input.contactId)
      .eq('status', 'open')
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (findError) {
      console.error('[ai/leads] existing deal lookup failed:', findError.message);
      return null;
    }

    if (existing) {
      return await appendToExistingDeal(
        admin,
        existing,
        summary,
        detectedValue,
        currency,
      );
    }

    const title = `Lead — ${truncate(input.contactName || 'WhatsApp contact', 100)}`;
    const { data: inserted, error: insertError } = await admin
      .from('deals')
      .insert({
        user_id: input.userId,
        pipeline_id: input.target.pipelineId,
        stage_id: input.target.stageId,
        contact_id: input.contactId,
        conversation_id: input.conversationId,
        title,
        value,
        currency,
        status: 'open',
        ai_created: true,
        notes: buildLeadNotes(summary),
      })
      .select('id')
      .single();

    if (insertError) {
      // The partial unique index can reject a concurrent duplicate.
      // Re-read and update instead of losing the lead.
      if (String((insertError as { code?: string }).code ?? '') === '23505') {
        const { data: raced } = await admin
          .from('deals')
          .select('id, notes, value')
          .eq('user_id', input.userId)
          .eq('contact_id', input.contactId)
          .eq('status', 'open')
          .order('updated_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (raced) {
          return await appendToExistingDeal(
            admin,
            raced,
            summary,
            detectedValue,
            currency,
          );
        }
      }
      console.error('[ai/leads] deal insert failed:', insertError.message);
      return null;
    }

    return inserted?.id
      ? { action: 'created', dealId: inserted.id }
      : null;
  } catch (err) {
    console.error(
      '[ai/leads] createOrUpdate threw:',
      err instanceof Error ? err.message : err,
    );
    return null;
  }
}

/**
 * Classify a finished AI conversation and create/update a lead when the
 * customer shows real buying intent. Never throws.
 */
export async function maybeCaptureLead(input: LeadCaptureInput): Promise<void> {
  try {
    const target = resolveLeadTarget(input.settings);
    if (!target) return;

    const detection = await detectLead(input);
    if (!detection?.isLead) return;

    const result = await createOrUpdateAiLead({
      userId: input.userId,
      contactId: input.contactId,
      conversationId: input.conversationId,
      contactName: input.contactName ?? null,
      target,
      summary: detection.summary,
      value: detection.value,
      currency: detection.currency,
      defaultCurrency: input.settings.leadCurrency,
      defaultValue: input.settings.leadDefaultValue,
    });

    if (result) {
      await logAiReply({
        userId: input.userId,
        conversationId: input.conversationId,
        contactId: input.contactId,
        status: 'success',
        action: 'lead',
        provider: input.settings.provider,
        model: input.settings.model,
        metadata: { result: result.action, deal_id: result.dealId },
      });
    }
  } catch (err) {
    console.error(
      '[ai/leads] capture failed:',
      err instanceof Error ? err.message : err,
    );
  }
}

/**
 * A customer asking for a human is treated as intent without spending an
 * extra classifier call.
 */
export async function captureLeadOnHandoff(
  input: HandoffLeadInput,
): Promise<void> {
  try {
    const target = resolveLeadTarget(input.settings);
    if (!target) return;

    const snippet = truncate(input.inboundText, 300);
    const summary = snippet
      ? `Customer asked to speak with a human: "${snippet}"`
      : 'Customer asked to speak with a human.';

    const result = await createOrUpdateAiLead({
      userId: input.userId,
      contactId: input.contactId,
      conversationId: input.conversationId,
      contactName: input.contactName ?? null,
      target,
      summary,
      value: null,
      currency: null,
      defaultCurrency: input.settings.leadCurrency,
      defaultValue: input.settings.leadDefaultValue,
    });

    if (result) {
      await logAiReply({
        userId: input.userId,
        conversationId: input.conversationId,
        contactId: input.contactId,
        status: 'success',
        action: 'lead',
        provider: input.settings.provider,
        model: input.settings.model,
        metadata: { result: result.action, deal_id: result.dealId, reason: 'handoff' },
      });
    }
  } catch (err) {
    console.error(
      '[ai/leads] handoff capture failed:',
      err instanceof Error ? err.message : err,
    );
  }
}
