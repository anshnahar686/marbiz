import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { isMissingRelationError, loadAiSettings } from '@/lib/ai/config';
import { callAiProvider } from '@/lib/ai/providers';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

interface Finding {
  level: 'ok' | 'warn' | 'error';
  message: string;
}

interface ConversationDiagnosis {
  id: string;
  contact_id: string | null;
  ai_paused: boolean;
  ai_last_reply_at: string | null;
  ai_last_reply_to_message_id: string | null;
  last_message_at: string | null;
  /** True when the AI columns were unavailable (partial migration). */
  ai_state_available: boolean;
}

/**
 * "Why isn't the AI replying?" health check.
 *
 * Runs every gate the reply pipeline checks — settings, key, pause state,
 * flows and provider reachability — and returns each result so the
 * settings UI can point at the exact blocking step.
 */
export async function POST(request: Request) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const limit = checkRateLimit(
      `ai-diagnose:${session.user.id}`,
      RATE_LIMITS.aiTest,
    );
    if (!limit.success) return rateLimitResponse(limit);

    const body = (await request.json().catch(() => ({}))) as {
      conversationId?: unknown;
      checkProvider?: unknown;
    };
    const requestedConversationId =
      typeof body.conversationId === 'string' && body.conversationId.trim()
        ? body.conversationId.trim()
        : null;
    const checkProvider = body.checkProvider !== false;

    const userId = session.user.id;
    const admin = createAdminClient();
    const findings: Finding[] = [];

    // --- Settings -----------------------------------------------------
    const settings = await loadAiSettings(userId);
    const settingsSummary = {
      exists: !!settings,
      enabled: !!settings?.isEnabled,
      provider: settings?.provider ?? null,
      model: settings?.model ?? null,
      has_api_key: !!settings?.apiKey,
      base_url: settings?.baseUrl ?? null,
    };

    if (!settings) {
      findings.push({
        level: 'error',
        message:
          'No AI settings saved for this account. Save the provider key and settings first.',
      });
    } else {
      if (!settings.isEnabled) {
        findings.push({
          level: 'error',
          message:
            'AI auto-reply is OFF. Turn the toggle on and click "Save AI settings".',
        });
      } else {
        findings.push({ level: 'ok', message: 'AI auto-reply is enabled.' });
      }
      if (!settings.apiKey && settings.provider !== 'custom') {
        findings.push({
          level: 'error',
          message:
            'API key is missing or cannot be decrypted (check ENCRYPTION_KEY matches the environment that saved it).',
        });
      } else if (settings.provider !== 'custom' || settings.apiKey) {
        findings.push({ level: 'ok', message: 'API key is available.' });
      }
    }

    // --- Conversation -------------------------------------------------
    let conversation: ConversationDiagnosis | null = null;
    try {
      let query = admin
        .from('conversations')
        .select(
          'id, contact_id, ai_paused, ai_last_reply_at, ai_last_reply_to_message_id, last_message_at',
        )
        .eq('user_id', userId);
      if (requestedConversationId) {
        query = query.eq('id', requestedConversationId);
      } else {
        query = query
          .order('last_message_at', { ascending: false })
          .limit(1);
      }
      const { data, error } = await query.maybeSingle();

      if (error) {
        if (!isMissingRelationError(error)) throw error;
      } else if (data) {
        conversation = {
          id: data.id,
          contact_id: data.contact_id ?? null,
          ai_paused: !!data.ai_paused,
          ai_last_reply_at: data.ai_last_reply_at ?? null,
          ai_last_reply_to_message_id:
            data.ai_last_reply_to_message_id ?? null,
          last_message_at: data.last_message_at ?? null,
          ai_state_available: true,
        };
      }
    } catch (err) {
      console.error('[ai/diagnose] conversation lookup failed:', err);
    }

    if (!conversation && requestedConversationId) {
      findings.push({
        level: 'warn',
        message: 'Conversation not found for this account.',
      });
    }
    if (conversation) {
      if (conversation.ai_paused) {
        findings.push({
          level: 'error',
          message:
            'AI is paused for this conversation. Open the inbox thread and click "Resume AI".',
        });
      } else {
        findings.push({
          level: 'ok',
          message: 'Conversation is not AI-paused.',
        });
      }
      if (!conversation.ai_state_available) {
        findings.push({
          level: 'warn',
          message:
            'Conversation AI columns are missing (migration 027 partial). Pause state cannot be read.',
        });
      }
    }

    // --- Flows --------------------------------------------------------
    let activeFlows: Array<{
      id: string;
      name: string;
      trigger_type: string;
    }> = [];
    let activeFlowRuns: Array<{
      id: string;
      flow_id: string;
      current_node_key: string | null;
      last_advanced_at: string | null;
    }> = [];

    try {
      const { data, error } = await admin
        .from('flows')
        .select('id, name, trigger_type')
        .eq('user_id', userId)
        .eq('status', 'active');
      if (error && !isMissingRelationError(error)) throw error;
      activeFlows = data ?? [];
    } catch (err) {
      console.error('[ai/diagnose] flows lookup failed:', err);
    }

    if (conversation?.contact_id) {
      try {
        const { data, error } = await admin
          .from('flow_runs')
          .select('id, flow_id, current_node_key, last_advanced_at')
          .eq('user_id', userId)
          .eq('contact_id', conversation.contact_id)
          .eq('status', 'active');
        if (error && !isMissingRelationError(error)) throw error;
        activeFlowRuns = data ?? [];
      } catch (err) {
        console.error('[ai/diagnose] flow runs lookup failed:', err);
      }
    }

    if (activeFlowRuns.length > 0) {
      findings.push({
        level: 'error',
        message: `This contact has ${activeFlowRuns.length} active Flow run(s). They consume inbound messages before the AI, so the AI is skipped.`,
      });
    }
    if (activeFlows.length > 0) {
      findings.push({
        level: 'warn',
        message: `${activeFlows.length} active Flow(s) exist. If a keyword matches, the Flow handles the message and the AI is skipped (check Recent activity for "flow_consumed").`,
      });
    }

    // --- Recent AI logs ----------------------------------------------
    let recentLogs: Array<{
      status: string;
      error: string | null;
      model: string | null;
      created_at: string;
    }> = [];
    try {
      const { data, error } = await admin
        .from('ai_reply_logs')
        .select('status, error, model, created_at')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(5);
      if (error) {
        if (!isMissingRelationError(error)) throw error;
      } else {
        recentLogs = data ?? [];
      }
    } catch (err) {
      console.error('[ai/diagnose] logs lookup failed:', err);
    }

    if (recentLogs.length === 0) {
      findings.push({
        level: 'warn',
        message:
          'No AI attempts logged yet. Send a brand-new WhatsApp message, then run this check again.',
      });
    }

    // --- Did the webhook even reach the AI pipeline? ------------------
    // Every inbound message now writes an ai_reply_logs row (sent, failed
    // or skipped). If the latest customer message is newer than the latest
    // log, the deployed webhook is not calling maybeReplyWithAI at all —
    // which almost always means an outdated build is serving the route.
    let lastInboundAt: string | null = null;
    if (conversation) {
      try {
        const { data, error } = await admin
          .from('messages')
          .select('created_at')
          .eq('conversation_id', conversation.id)
          .eq('sender_type', 'customer')
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (error) {
          if (!isMissingRelationError(error)) throw error;
        } else {
          lastInboundAt = data?.created_at ?? null;
        }
      } catch (err) {
        console.error('[ai/diagnose] inbound lookup failed:', err);
      }
    }

    const latestLogAt = recentLogs[0]?.created_at ?? null;
    if (lastInboundAt) {
      const inboundMs = new Date(lastInboundAt).getTime();
      const logMs = latestLogAt ? new Date(latestLogAt).getTime() : null;
      if (logMs === null || logMs < inboundMs) {
        findings.push({
          level: 'error',
          message: `A customer message arrived at ${new Date(
            lastInboundAt,
          ).toLocaleString()} but no AI attempt was logged afterwards. The deployed webhook is not calling the AI pipeline — redeploy the latest code (and clear the old .next build).`,
        });
      } else {
        findings.push({
          level: 'ok',
          message: 'The webhook is logging AI attempts for new inbound messages.',
        });
      }
    }

    // --- Provider reachability ---------------------------------------
    const providerResult = {
      checked: false,
      ok: false,
      latency_ms: null as number | null,
      error: null as string | null,
    };
    if (checkProvider && settings) {
      if (!settings.apiKey && settings.provider !== 'custom') {
        providerResult.error = 'No API key to test with.';
      } else {
        providerResult.checked = true;
        const startedAt = Date.now();
        try {
          await callAiProvider({
            provider: settings.provider,
            apiKey: settings.apiKey ?? '',
            model: settings.model,
            baseUrl: settings.baseUrl,
            system: 'You are a health check. Reply with the single word OK.',
            history: [{ role: 'user', content: 'ping' }],
            maxTokens: 8,
          });
          providerResult.ok = true;
          providerResult.latency_ms = Date.now() - startedAt;
          findings.push({
            level: 'ok',
            message: `Provider responded in ${providerResult.latency_ms}ms.`,
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          providerResult.error = message;
          providerResult.latency_ms = Date.now() - startedAt;
          findings.push({
            level: 'error',
            message: `Provider error: ${message}`,
          });
        }
      }
    }

    if (!findings.some((f) => f.level === 'error')) {
      findings.push({
        level: 'ok',
        message:
          'All blocking checks passed. Send a fresh inbound message to test end-to-end.',
      });
    }

    return NextResponse.json({
      settings: settingsSummary,
      conversation,
      active_flows: activeFlows,
      active_flow_runs: activeFlowRuns,
      recent_logs: recentLogs,
      last_inbound_at: lastInboundAt,
      provider: providerResult,
      findings,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'AI diagnosis failed';
    console.error('[ai/diagnose]', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
