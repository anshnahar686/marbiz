import { describe, expect, it } from 'vitest';
import {
  buildConversationMessages,
  buildSystemPrompt,
  sanitizeAiReply,
} from './prompt';
import type { ResolvedAiSettings } from './types';

const SETTINGS: ResolvedAiSettings = {
  userId: 'user-1',
  isEnabled: true,
  provider: 'openai',
  apiKey: 'sk-test',
  model: 'gpt-4o-mini',
  baseUrl: null,
  systemPrompt: 'We sell custom coffee beans in Pune.',
  knowledgeBase: 'Q: Do you deliver?\nA: Yes, within 10 km.',
  tone: 'friendly',
  replyDelayMs: 0,
  maxRepliesPerConversationHour: 10,
  dailyReplyCap: 200,
  handoffKeywords: ['human'],
  handoffMessage: null,
  pauseOnHumanReply: true,
  leadCreationEnabled: false,
  leadPipelineId: null,
  leadStageId: null,
  leadDefaultValue: 0,
  leadCurrency: 'INR',
};

describe('buildSystemPrompt', () => {
  it('includes business info, knowledge base and rules', () => {
    const prompt = buildSystemPrompt(SETTINGS, { contactName: 'Asha' });
    expect(prompt).toContain('We sell custom coffee beans in Pune.');
    expect(prompt).toContain('Q: Do you deliver?');
    expect(prompt).toContain('Customer name: Asha');
    expect(prompt).toContain('RULES');
    // Guardrail language must be present — it is what stops hallucinations.
    expect(prompt).toMatch(/Never invent prices/i);
  });

  it('falls back to an explicit marker when no business info is set', () => {
    const prompt = buildSystemPrompt(
      { ...SETTINGS, systemPrompt: '', knowledgeBase: '' },
      {},
    );
    expect(prompt).toContain('(No business description provided.)');
    expect(prompt).not.toContain('KNOWLEDGE BASE / FAQ');
  });
});

describe('buildConversationMessages', () => {
  it('maps roles, merges consecutive turns, and ends with the inbound text', () => {
    const messages = buildConversationMessages(
      [
        { sender_type: 'customer', content_text: 'Hi' },
        { sender_type: 'customer', content_text: 'Are you open?' },
        { sender_type: 'bot', content_text: 'Yes, 9 to 6.' },
      ],
      'Great, thanks',
    );

    expect(messages[0]).toEqual({ role: 'user', content: 'Hi\nAre you open?' });
    expect(messages[1]).toEqual({ role: 'assistant', content: 'Yes, 9 to 6.' });
    expect(messages[messages.length - 1]).toEqual({
      role: 'user',
      content: 'Great, thanks',
    });
  });

  it('never starts with an assistant turn', () => {
    const messages = buildConversationMessages(
      [{ sender_type: 'bot', content_text: 'Welcome!' }],
      'Hello',
    );
    expect(messages[0].role).toBe('user');
  });

  it('does not duplicate the inbound text when it is already the last user turn', () => {
    const messages = buildConversationMessages(
      [{ sender_type: 'customer', content_text: 'Hello' }],
      'Hello',
    );
    expect(messages).toEqual([{ role: 'user', content: 'Hello' }]);
  });

  it('skips unhelpful placeholder messages', () => {
    const messages = buildConversationMessages(
      [
        { sender_type: 'customer', content_text: '[Unsupported message type: audio]' },
        { sender_type: 'customer', content_text: '[Interactive reply]' },
        { sender_type: 'customer', content_text: 'Real question' },
      ],
      '',
    );
    expect(messages).toEqual([{ role: 'user', content: 'Real question' }]);
  });
});

describe('sanitizeAiReply', () => {
  it('strips role prefixes and markdown noise', () => {
    const reply = sanitizeAiReply(
      'Assistant: ## Opening hours\nWe are open **9am–6pm** every day.\n```\n```',
    );
    expect(reply).toBe('Opening hours\nWe are open *9am–6pm* every day.');
    expect(reply).not.toContain('Assistant:');
    expect(reply).not.toContain('##');
  });

  it('returns an empty string for empty output', () => {
    expect(sanitizeAiReply('   ')).toBe('');
  });

  it('truncates very long replies', () => {
    const reply = sanitizeAiReply('a'.repeat(10_000));
    expect(reply.length).toBeLessThanOrEqual(4_000);
  });
});
