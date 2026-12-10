import type { ResolvedAiSettings } from './types';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * True when the customer is explicitly asking for a human. Matches whole
 * words for single-token keywords (so "helpful" does not trigger "help")
 * and plain substrings for multi-word phrases.
 */
export function isHandoffRequest(
  text: string,
  keywords: string[],
): boolean {
  const normalized = (text ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (!normalized) return false;

  for (const raw of keywords ?? []) {
    const keyword = raw.trim().toLowerCase();
    if (!keyword) continue;

    if (/^[a-z0-9 ]+$/.test(keyword)) {
      const re = new RegExp(
        `(^|[^a-z0-9])${escapeRegExp(keyword)}([^a-z0-9]|$)`,
      );
      if (re.test(normalized)) return true;
    } else if (normalized.includes(keyword)) {
      return true;
    }
  }
  return false;
}

export interface ReplyCaps {
  /** Successful AI replies in this conversation over the last hour. */
  perConversationLastHour: number;
  /** Successful AI replies for this account over the last 24 hours. */
  perUserLast24h: number;
}

export interface CapCheckResult {
  allowed: boolean;
  reason: string;
}

export function checkCaps(
  settings: Pick<
    ResolvedAiSettings,
    'maxRepliesPerConversationHour' | 'dailyReplyCap'
  >,
  caps: ReplyCaps,
): CapCheckResult {
  if (caps.perConversationLastHour >= settings.maxRepliesPerConversationHour) {
    return { allowed: false, reason: 'conversation_hourly_cap' };
  }
  if (caps.perUserLast24h >= settings.dailyReplyCap) {
    return { allowed: false, reason: 'account_daily_cap' };
  }
  return { allowed: true, reason: '' };
}
