import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { loadAiSettings } from '@/lib/ai/config';
import { buildSystemPrompt, sanitizeAiReply } from '@/lib/ai/prompt';
import { callAiProvider } from '@/lib/ai/providers';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

const DEFAULT_TEST_MESSAGE =
  'Hi! I have a quick question about what you offer. Can you help?';

export async function POST(request: Request) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const limit = checkRateLimit(`ai-test:${session.user.id}`, RATE_LIMITS.aiTest);
    if (!limit.success) return rateLimitResponse(limit);

    const body = (await request.json().catch(() => ({}))) as {
      message?: unknown;
    };
    const testMessage =
      typeof body.message === 'string' && body.message.trim()
        ? body.message.trim().slice(0, 1_000)
        : DEFAULT_TEST_MESSAGE;

    const settings = await loadAiSettings(session.user.id);
    if (!settings) {
      return NextResponse.json(
        { error: 'Save your AI settings first.' },
        { status: 400 },
      );
    }
    if (!settings.isEnabled) {
      return NextResponse.json(
        {
          error:
            'AI auto-reply is off. Turn it on and click "Save AI settings" before testing.',
        },
        { status: 400 },
      );
    }
    if (!settings.apiKey && settings.provider !== 'custom') {
      return NextResponse.json(
        { error: 'Add an API key before testing.' },
        { status: 400 },
      );
    }

    const startedAt = Date.now();
    const completion = await callAiProvider({
      provider: settings.provider,
      apiKey: settings.apiKey ?? '',
      model: settings.model,
      baseUrl: settings.baseUrl,
      system: buildSystemPrompt(settings, { contactName: 'Test Customer' }),
      history: [{ role: 'user', content: testMessage }],
    });

    const reply = sanitizeAiReply(completion.text);
    if (!reply) {
      return NextResponse.json(
        { error: 'The model returned an empty reply. Try another model.' },
        { status: 502 },
      );
    }

    return NextResponse.json({
      reply,
      provider: settings.provider,
      model: settings.model,
      latency_ms: Date.now() - startedAt,
      tokens_in: completion.tokensIn,
      tokens_out: completion.tokensOut,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'AI test failed';
    console.error('[ai/test]', message);
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
