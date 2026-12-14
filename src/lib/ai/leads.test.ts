import { describe, expect, it } from 'vitest';
import {
  buildLeadClassifierPrompt,
  parseLeadJson,
  resolveLeadTarget,
} from './leads';
import type { ResolvedAiSettings } from './types';

function settings(
  overrides: Partial<ResolvedAiSettings> = {},
): ResolvedAiSettings {
  return {
    userId: 'user-1',
    isEnabled: true,
    provider: 'openai',
    apiKey: 'sk-test',
    model: 'gpt-4o-mini',
    baseUrl: null,
    systemPrompt: '',
    knowledgeBase: '',
    tone: 'friendly',
    replyDelayMs: 0,
    maxRepliesPerConversationHour: 10,
    dailyReplyCap: 200,
    handoffKeywords: ['human'],
    handoffMessage: null,
    pauseOnHumanReply: true,
    leadCreationEnabled: true,
    leadPipelineId: '11111111-1111-1111-1111-111111111111',
    leadStageId: '22222222-2222-2222-2222-222222222222',
    leadDefaultValue: 0,
    leadCurrency: 'INR',
    ...overrides,
  };
}

describe('parseLeadJson', () => {
  it('parses a plain JSON object', () => {
    const result = parseLeadJson(
      '{"is_lead":true,"summary":"Wants 2kg coffee delivered to Kothrud.","value":1500,"currency":"INR"}',
    );
    expect(result).toEqual({
      isLead: true,
      summary: 'Wants 2kg coffee delivered to Kothrud.',
      value: 1500,
      currency: 'INR',
    });
  });

  it('strips markdown fences and surrounding prose', () => {
    const result = parseLeadJson(
      'Sure, here you go:\n```json\n{"is_lead": true, "summary": "Asked for a quote.", "value": null, "currency": null}\n```\nDone.',
    );
    expect(result.isLead).toBe(true);
    expect(result.summary).toBe('Asked for a quote.');
    expect(result.value).toBeNull();
    expect(result.currency).toBeNull();
  });

  it('accepts camelCase and alternate value keys', () => {
    const result = parseLeadJson(
      '{"isLead":"true","summary":"Needs a website.","budget":"25000","currency":"usd"}',
    );
    expect(result.isLead).toBe(true);
    expect(result.value).toBe(25000);
    expect(result.currency).toBe('USD');
  });

  it('treats non-lead responses as empty', () => {
    expect(parseLeadJson('{"is_lead":false,"summary":"Just said hi."}')).toEqual({
      isLead: false,
      summary: '',
      value: null,
      currency: null,
    });
    expect(parseLeadJson('{"is_lead":false,"summary":"Spam","value":10}').value).toBeNull();
  });

  it('ignores invalid numbers, currencies and missing summaries', () => {
    const result = parseLeadJson(
      '{"is_lead":true,"value":"lots","currency":"XYZ"}',
    );
    expect(result.isLead).toBe(true);
    expect(result.summary).toBe('');
    expect(result.value).toBeNull();
    expect(result.currency).toBeNull();
  });

  it('never throws on malformed input', () => {
    for (const raw of ['', 'not json', '{', '[1,2,3]', 'null']) {
      expect(() => parseLeadJson(raw)).not.toThrow();
      expect(parseLeadJson(raw).isLead).toBe(false);
    }
  });

  it('truncates an oversized summary', () => {
    const summary = 'a'.repeat(2_000);
    const result = parseLeadJson(
      JSON.stringify({ is_lead: true, summary, value: null, currency: null }),
    );
    expect(result.summary.length).toBeLessThanOrEqual(601);
    expect(result.summary.endsWith('…')).toBe(true);
  });
});

describe('resolveLeadTarget', () => {
  it('returns the configured pipeline and stage', () => {
    expect(resolveLeadTarget(settings())).toEqual({
      pipelineId: '11111111-1111-1111-1111-111111111111',
      stageId: '22222222-2222-2222-2222-222222222222',
    });
  });

  it('returns null when the feature is off', () => {
    expect(resolveLeadTarget(settings({ leadCreationEnabled: false }))).toBeNull();
  });

  it('returns null when the target is incomplete', () => {
    expect(resolveLeadTarget(settings({ leadStageId: null }))).toBeNull();
    expect(resolveLeadTarget(settings({ leadPipelineId: null }))).toBeNull();
  });
});

describe('buildLeadClassifierPrompt', () => {
  it('includes the business description and the JSON contract', () => {
    const prompt = buildLeadClassifierPrompt({
      systemPrompt: 'We sell custom coffee beans in Pune.',
    });
    expect(prompt).toContain('We sell custom coffee beans in Pune.');
    expect(prompt).toContain('"is_lead"');
    expect(prompt).toContain('Return ONLY a single minified JSON object');
  });

  it('falls back when there is no business description', () => {
    expect(buildLeadClassifierPrompt({ systemPrompt: '' })).toContain(
      '(No business description provided.)',
    );
  });
});
