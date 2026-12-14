import { createAdminClient } from '@/lib/supabase/admin';
import { engineSendText } from '@/lib/flows/meta-send';
import { loadAiSettings } from './config';
import {
  buildConversationMessages,
  buildSystemPrompt,
  sanitizeAiReply,
} from './prompt';
import { callAiProvider } from './providers';
import { checkCaps, isHandoffRequest } from './guardrails';
import { captureLeadOnHandoff, maybeCaptureLead } from './leads';
import { logAiReply } from './logging';
import type { AiPromptHistoryRow } from './types';

export interface AiReplyInput {
  userId: string;
  contactId: string;
  conversationId: string;
  contactName?: string | null;
  inboundText: string;
  /** Meta's message id for the inbound message being answered. */
  metaMessageId: string;
}

export interface AiReplyResult {
  /** True when the AI sent a message (so automations must not send another). */
  handled: boolean;
  reason: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Generate and send one AI reply for an inbound WhatsApp message.
 *
 * Called from the webhook after Flows have had a chance to consume the
 * message. Never throws — every failure is logged to ai_reply_logs so the
 * webhook can keep processing in the background.
 */
export async function maybeReplyWithAI(
  input: AiReplyInput,
): Promise<AiReplyResult> {
  const admin = createAdminClient();

  // Resolve the internal inbound row early — used for dedupe, logging and
  // the "latest message wins" check.
  type InboundRow = { id: string; created_at: string };
  let inboundRow: InboundRow | null = null;
  let settings: Awaited<ReturnType<typeof loadAiSettings>> = null;

  /**
   * Record why the pipeline stopped before it could answer. Historically
   * these early returns were silent, which made "AI not replying" almost
   * impossible to debug from the activity panel. Every skip now writes a
   * `skipped` row with the reason in `error`.
   */
  const logSkip = async (
    reason: string,
    resolved: Awaited<ReturnType<typeof loadAiSettings>> = null,
  ): Promise<void> => {
    await logAiReply({
      userId: input.userId,
      conversationId: input.conversationId,
      contactId: input.contactId,
      inboundMessageId: inboundRow?.id ?? null,
      status: 'skipped',
      provider: resolved?.provider ?? null,
      model: resolved?.model ?? null,
      error: reason,
    });
  };

  try {
    const [settingsResult, inboundResult] = await Promise.all([
      loadAiSettings(input.userId),
      admin
        .from('messages')
        .select('id, created_at')
        .eq('conversation_id', input.conversationId)
        .eq('message_id', input.metaMessageId)
        .maybeSingle(),
    ]);
    settings = settingsResult;
    inboundRow = (inboundResult.data as InboundRow | null) ?? null;
  } catch (err) {
    console.error('[ai] startup lookup failed:', errorMessage(err));
    await logSkip('lookup_error');
    return { handled: false, reason: 'lookup_error' };
  }

  if (!settings) {
    await logSkip('no_settings');
    return { handled: false, reason: 'disabled' };
  }
  if (!settings.isEnabled) {
    await logSkip('disabled', settings);
    return { handled: false, reason: 'disabled' };
  }
  if (!settings.apiKey && settings.provider !== 'custom') {
    const reason = 'no_api_key';
    await logSkip(reason, settings);
    return { handled: false, reason };
  }

  const inboundText = (input.inboundText ?? '').trim();
  if (!inboundText) {
    await logSkip('no_text', settings);
    return { handled: false, reason: 'no_text' };
  }

  let aiPaused = false;
  let lastReplyTo: string | null = null;
  try {
    const { data: conversation, error } = await admin
      .from('conversations')
      .select('id, ai_paused, ai_last_reply_to_message_id')
      .eq('id', input.conversationId)
      .maybeSingle();

    if (error) {
      // Partial migration: AI state columns missing. Fall back to a
      // plain existence check and assume not paused.
      const { data: basic } = await admin
        .from('conversations')
        .select('id')
        .eq('id', input.conversationId)
        .maybeSingle();
      if (!basic) {
        await logSkip('conversation_not_found', settings);
        return { handled: false, reason: 'conversation_not_found' };
      }
    } else if (!conversation) {
      await logSkip('conversation_not_found', settings);
      return { handled: false, reason: 'conversation_not_found' };
    } else {
      aiPaused = !!conversation.ai_paused;
      lastReplyTo = conversation.ai_last_reply_to_message_id ?? null;
    }
  } catch (err) {
    console.error('[ai] conversation lookup failed:', errorMessage(err));
    await logSkip('conversation_lookup_error', settings);
    return { handled: false, reason: 'conversation_lookup_error' };
  }

  if (aiPaused) {
    await logSkip('paused', settings);
    return { handled: false, reason: 'paused' };
  }

  const nowIso = new Date().toISOString();

  // --- Human handoff -------------------------------------------------
  if (isHandoffRequest(inboundText, settings.handoffKeywords)) {
    try {
      await admin
        .from('conversations')
        .update({ ai_paused: true, updated_at: nowIso })
        .eq('id', input.conversationId);
    } catch (err) {
      console.error('[ai] failed to pause on handoff:', errorMessage(err));
    }

    try {
      await admin.from('contact_notes').insert({
        contact_id: input.contactId,
        user_id: input.userId,
        note_text: `AI handed off to a human — customer asked for one ("${inboundText.slice(
          0,
          200,
        )}"). AI is now paused for this conversation.`,
      });
    } catch (err) {
      console.error('[ai] handoff note failed:', errorMessage(err));
    }

    let sent = false;
    const handoffMessage = settings.handoffMessage?.trim();
    if (handoffMessage) {
      try {
        await engineSendText({
          userId: input.userId,
          conversationId: input.conversationId,
          contactId: input.contactId,
          text: handoffMessage,
        });
        sent = true;
      } catch (err) {
        await logAiReply({
          userId: input.userId,
          conversationId: input.conversationId,
          contactId: input.contactId,
          inboundMessageId: inboundRow?.id ?? null,
          status: 'failed',
          provider: settings.provider,
          model: settings.model,
          error: `handoff message send failed: ${errorMessage(err)}`,
        });
      }
    }

    await logAiReply({
      userId: input.userId,
      conversationId: input.conversationId,
      contactId: input.contactId,
      inboundMessageId: inboundRow?.id ?? null,
      status: 'skipped',
      provider: settings.provider,
      model: settings.model,
      error: 'handoff_keyword',
    });

    // Asking for a human is a strong buying signal — capture the lead
    // without spending an extra classifier call.
    if (settings.leadCreationEnabled) {
      await captureLeadOnHandoff({
        userId: input.userId,
        contactId: input.contactId,
        conversationId: input.conversationId,
        settings,
        contactName: input.contactName ?? null,
        inboundText,
      });
    }

    return { handled: sent, reason: 'handoff' };
  }

  // --- Dedupe replayed webhooks -------------------------------------
  if (lastReplyTo && lastReplyTo === input.metaMessageId) {
    await logAiReply({
      userId: input.userId,
      conversationId: input.conversationId,
      contactId: input.contactId,
      inboundMessageId: inboundRow?.id ?? null,
      status: 'skipped',
      provider: settings.provider,
      model: settings.model,
      error: 'duplicate_inbound',
    });
    return { handled: false, reason: 'duplicate' };
  }

  const isSuperseded = async (): Promise<boolean> => {
    if (!inboundRow?.created_at) return false;
    const { count } = await admin
      .from('messages')
      .select('*', { count: 'exact', head: true })
      .eq('conversation_id', input.conversationId)
      .eq('sender_type', 'customer')
      .gte('created_at', inboundRow.created_at)
      .neq('id', inboundRow.id);
    return (count ?? 0) > 0;
  };

  // Another message arrived while we were starting — let that one be
  // answered instead of replying twice.
  try {
    if (await isSuperseded()) {
      await logAiReply({
        userId: input.userId,
        conversationId: input.conversationId,
        contactId: input.contactId,
        inboundMessageId: inboundRow?.id ?? null,
        status: 'skipped',
        provider: settings.provider,
        model: settings.model,
        error: 'superseded_by_newer_message',
      });
      return { handled: false, reason: 'superseded' };
    }
  } catch (err) {
    console.error('[ai] supersede check failed:', errorMessage(err));
  }

  // --- Rate caps ------------------------------------------------------
  try {
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    // Only count actual replies. Lead-capture logs (action='lead') carry a
    // `success` status too, but no inbound message id — excluding rows
    // without one keeps them from consuming the reply allowance.
    const [convCount, userCount] = await Promise.all([
      admin
        .from('ai_reply_logs')
        .select('*', { count: 'exact', head: true })
        .eq('conversation_id', input.conversationId)
        .eq('status', 'success')
        .not('inbound_message_id', 'is', null)
        .gte('created_at', hourAgo),
      admin
        .from('ai_reply_logs')
        .select('*', { count: 'exact', head: true })
        .eq('user_id', input.userId)
        .eq('status', 'success')
        .not('inbound_message_id', 'is', null)
        .gte('created_at', dayAgo),
    ]);

    const capCheck = checkCaps(settings, {
      perConversationLastHour: convCount.count ?? 0,
      perUserLast24h: userCount.count ?? 0,
    });
    if (!capCheck.allowed) {
      await logAiReply({
        userId: input.userId,
        conversationId: input.conversationId,
        contactId: input.contactId,
        inboundMessageId: inboundRow?.id ?? null,
        status: 'skipped',
        provider: settings.provider,
        model: settings.model,
        error: capCheck.reason,
      });
      return { handled: false, reason: capCheck.reason };
    }
  } catch (err) {
    // If the log table is unavailable we still allow a reply — a missing
    // cap check should not silently disable the whole feature.
    console.error('[ai] cap check failed:', errorMessage(err));
  }

  // --- Build prompt ---------------------------------------------------
  let history: AiPromptHistoryRow[] = [];
  try {
    const { data } = await admin
      .from('messages')
      .select('sender_type, content_text, created_at')
      .eq('conversation_id', input.conversationId)
      .order('created_at', { ascending: false })
      .limit(40);
    history = (data ?? []).slice().reverse();
  } catch (err) {
    console.error('[ai] history lookup failed:', errorMessage(err));
  }

  const system = buildSystemPrompt(settings, {
    contactName: input.contactName ?? null,
  });
  const messages = buildConversationMessages(history, inboundText);

  if (settings.replyDelayMs > 0) {
    await sleep(Math.min(settings.replyDelayMs, 8_000));
  }

  // --- Generate -------------------------------------------------------
  const startedAt = Date.now();
  let completion: Awaited<ReturnType<typeof callAiProvider>>;
  try {
    completion = await callAiProvider({
      provider: settings.provider,
      apiKey: settings.apiKey ?? '',
      model: settings.model,
      baseUrl: settings.baseUrl,
      system,
      history: messages,
    });
  } catch (err) {
    await logAiReply({
      userId: input.userId,
      conversationId: input.conversationId,
      contactId: input.contactId,
      inboundMessageId: inboundRow?.id ?? null,
      status: 'failed',
      provider: settings.provider,
      model: settings.model,
      latencyMs: Date.now() - startedAt,
      error: errorMessage(err),
    });
    return { handled: false, reason: 'provider_error' };
  }

  const reply = sanitizeAiReply(completion.text);
  if (!reply) {
    await logAiReply({
      userId: input.userId,
      conversationId: input.conversationId,
      contactId: input.contactId,
      inboundMessageId: inboundRow?.id ?? null,
      status: 'failed',
      provider: settings.provider,
      model: settings.model,
      tokensIn: completion.tokensIn,
      tokensOut: completion.tokensOut,
      latencyMs: Date.now() - startedAt,
      error: 'empty_response',
    });
    return { handled: false, reason: 'empty_response' };
  }

  // A newer customer message may have landed while the model was
  // thinking — answer that one instead.
  try {
    if (await isSuperseded()) {
      await logAiReply({
        userId: input.userId,
        conversationId: input.conversationId,
        contactId: input.contactId,
        inboundMessageId: inboundRow?.id ?? null,
        status: 'skipped',
        provider: settings.provider,
        model: settings.model,
        tokensIn: completion.tokensIn,
        tokensOut: completion.tokensOut,
        latencyMs: Date.now() - startedAt,
        error: 'superseded_by_newer_message',
      });
      return { handled: false, reason: 'superseded' };
    }
  } catch (err) {
    console.error('[ai] post-generation supersede check failed:', errorMessage(err));
  }

  // --- Send -----------------------------------------------------------
  try {
    await engineSendText({
      userId: input.userId,
      conversationId: input.conversationId,
      contactId: input.contactId,
      text: reply,
      aiGenerated: true,
    });
  } catch (err) {
    await logAiReply({
      userId: input.userId,
      conversationId: input.conversationId,
      contactId: input.contactId,
      inboundMessageId: inboundRow?.id ?? null,
      status: 'failed',
      provider: settings.provider,
      model: settings.model,
      tokensIn: completion.tokensIn,
      tokensOut: completion.tokensOut,
      latencyMs: Date.now() - startedAt,
      error: `send failed: ${errorMessage(err)}`,
    });
    return { handled: false, reason: 'send_failed' };
  }

  try {
    await admin
      .from('conversations')
      .update({
        ai_last_reply_at: new Date().toISOString(),
        ai_last_reply_to_message_id: input.metaMessageId,
        updated_at: new Date().toISOString(),
      })
      .eq('id', input.conversationId);
  } catch (err) {
    console.error('[ai] failed to persist AI reply state:', errorMessage(err));
  }

  await logAiReply({
    userId: input.userId,
    conversationId: input.conversationId,
    contactId: input.contactId,
    inboundMessageId: inboundRow?.id ?? null,
    status: 'success',
    provider: settings.provider,
    model: settings.model,
    tokensIn: completion.tokensIn,
    tokensOut: completion.tokensOut,
    latencyMs: Date.now() - startedAt,
  });

  // The reply is sent. Classify the conversation and create/update a lead
  // when the customer shows genuine intent. Never affects the reply.
  if (settings.leadCreationEnabled) {
    await maybeCaptureLead({
      userId: input.userId,
      contactId: input.contactId,
      conversationId: input.conversationId,
      settings,
      history,
      contactName: input.contactName ?? null,
      inboundText,
      assistantReply: reply,
    });
  }

  return { handled: true, reason: 'sent' };
}
