import { describe, expect, it } from 'vitest';
import { checkCaps, isHandoffRequest } from './guardrails';

describe('isHandoffRequest', () => {
  it('matches a whole-word keyword', () => {
    expect(isHandoffRequest('I need a human please', ['human'])).toBe(true);
    expect(isHandoffRequest('HUMAN', ['human'])).toBe(true);
  });

  it('does not match a keyword embedded inside another word', () => {
    expect(isHandoffRequest('Thanks, that was helpful', ['help'])).toBe(false);
    expect(isHandoffRequest('I am an agentic person', ['agent'])).toBe(false);
  });

  it('matches multi-word phrases', () => {
    expect(
      isHandoffRequest('Can I talk to a real person?', ['real person']),
    ).toBe(true);
  });

  it('returns false for empty text or keywords', () => {
    expect(isHandoffRequest('', ['human'])).toBe(false);
    expect(isHandoffRequest('hello', [])).toBe(false);
  });
});

describe('checkCaps', () => {
  const settings = {
    maxRepliesPerConversationHour: 3,
    dailyReplyCap: 50,
  };

  it('allows below both caps', () => {
    expect(
      checkCaps(settings, { perConversationLastHour: 2, perUserLast24h: 49 }),
    ).toEqual({ allowed: true, reason: '' });
  });

  it('blocks at the conversation hourly cap', () => {
    expect(
      checkCaps(settings, { perConversationLastHour: 3, perUserLast24h: 0 }),
    ).toEqual({ allowed: false, reason: 'conversation_hourly_cap' });
  });

  it('blocks at the account daily cap', () => {
    expect(
      checkCaps(settings, { perConversationLastHour: 0, perUserLast24h: 50 }),
    ).toEqual({ allowed: false, reason: 'account_daily_cap' });
  });
});
