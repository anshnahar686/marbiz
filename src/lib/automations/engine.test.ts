import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Automation } from '@/types';

const engineSendText = vi.fn(async () => ({ whatsapp_message_id: 'wamid.1' }));
const engineSendTemplate = vi.fn(async () => ({ whatsapp_message_id: 'wamid.2' }));

vi.mock('./meta-send', () => ({
  engineSendText,
  engineSendTemplate,
}));

const AUTOMATION: Automation = {
  id: 'auto-1',
  user_id: 'user-1',
  name: 'Greeting',
  trigger_type: 'new_message_received',
  trigger_config: {},
  is_active: true,
  execution_count: 0,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
} as unknown as Automation;

const STEP = {
  id: 'step-1',
  automation_id: AUTOMATION.id,
  parent_step_id: null,
  branch: null,
  position: 0,
  step_type: 'send_message',
  step_config: { text: 'Hello {{message.text}}' },
};

function resolveFor(table: string, op: string) {
  if (table === 'automations') return { data: [AUTOMATION], error: null };
  if (table === 'automation_steps') return { data: [STEP], error: null };
  if (table === 'automation_logs') {
    if (op === 'insert') return { data: { id: 'log-1' }, error: null };
    if (op === 'select')
      return { data: { steps_executed: [], status: 'success' }, error: null };
    return { error: null };
  }
  return { data: null, error: null };
}

function createAdminMock() {
  return {
    from(table: string) {
      let op = 'select';
      const builder: Record<string, unknown> = {
        select: () => builder,
        insert: () => {
          op = 'insert';
          return builder;
        },
        update: () => {
          op = 'update';
          return builder;
        },
        match: () => Promise.resolve(resolveFor(table, op)),
        eq: () => builder,
        gte: () => builder,
        is: () => builder,
        order: () => Promise.resolve(resolveFor(table, op)),
        single: () => Promise.resolve(resolveFor(table, op)),
        maybeSingle: () => Promise.resolve(resolveFor(table, op)),
        then: (
          resolve: (value: unknown) => unknown,
          reject: (reason: unknown) => unknown,
        ) => Promise.resolve(resolveFor(table, op)).then(resolve, reject),
      };
      return builder;
    },
    rpc: async () => ({ data: null, error: null }),
  };
}

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => createAdminMock(),
}));

const { runAutomationsForTrigger } = await import('./engine');

describe('runAutomationsForTrigger — suppressOutbound', () => {
  beforeEach(() => {
    engineSendText.mockClear();
    engineSendTemplate.mockClear();
  });

  it('sends automation messages normally', async () => {
    await runAutomationsForTrigger({
      userId: 'user-1',
      triggerType: 'new_message_received',
      contactId: 'contact-1',
      context: { message_text: 'Hi', conversation_id: 'conv-1' },
    });

    expect(engineSendText).toHaveBeenCalledTimes(1);
    expect(engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Hello Hi', conversationId: 'conv-1' }),
    );
  });

  it('skips outbound steps when the AI already replied', async () => {
    await runAutomationsForTrigger({
      userId: 'user-1',
      triggerType: 'new_message_received',
      contactId: 'contact-1',
      context: { message_text: 'Hi', conversation_id: 'conv-1' },
      suppressOutbound: true,
    });

    expect(engineSendText).not.toHaveBeenCalled();
    expect(engineSendTemplate).not.toHaveBeenCalled();
  });
});
