import { createAdminClient } from '@/lib/supabase/admin';
import { isMissingColumnError, isMissingRelationError } from './config';
import type { AiReplyLogStatus } from '@/types';

export interface AiReplyLogInput {
  userId: string;
  conversationId: string;
  contactId: string;
  inboundMessageId?: string | null;
  status: AiReplyLogStatus;
  provider?: string | null;
  model?: string | null;
  tokensIn?: number;
  tokensOut?: number;
  latencyMs?: number;
  error?: string | null;
  /** 'reply' (default) or 'lead'. */
  action?: string;
  metadata?: Record<string, unknown> | null;
}

/** Best-effort log insert. Never throws — logging must not break replies. */
export async function logAiReply(input: AiReplyLogInput): Promise<void> {
  try {
    const admin = createAdminClient();
    const baseRow = {
      user_id: input.userId,
      conversation_id: input.conversationId,
      contact_id: input.contactId,
      inbound_message_id: input.inboundMessageId ?? null,
      status: input.status,
      provider: input.provider ?? null,
      model: input.model ?? null,
      tokens_in: input.tokensIn ?? null,
      tokens_out: input.tokensOut ?? null,
      latency_ms: input.latencyMs ?? null,
      error: input.error ? input.error.slice(0, 2_000) : null,
    };

    let { error } = await admin.from('ai_reply_logs').insert({
      ...baseRow,
      action: input.action ?? 'reply',
      metadata: input.metadata ?? null,
    });

    // Migration 028 (action/metadata) may not be applied yet. Retry with
    // the original shape so reply logging keeps working.
    if (error && isMissingColumnError(error)) {
      ({ error } = await admin.from('ai_reply_logs').insert(baseRow));
    }

    if (error && !isMissingRelationError(error)) {
      console.error('[ai] log insert failed:', error.message);
    }
  } catch (err) {
    console.error(
      '[ai] log insert threw:',
      err instanceof Error ? err.message : err,
    );
  }
}
