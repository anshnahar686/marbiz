import type { AiProvider } from '@/types';

/**
 * Client-safe provider metadata. Imported by both the settings UI and
 * the server-side adapters so model suggestions and base URLs stay in
 * one place. No secrets or server-only imports here.
 */
export interface AiProviderPreset {
  id: AiProvider;
  label: string;
  description: string;
  defaultModel: string;
  models: string[];
  /** Custom OpenAI-compatible endpoint — the owner must supply base_url. */
  requiresBaseUrl?: boolean;
  apiKeyPlaceholder: string;
  docsUrl?: string;
}

export const AI_PROVIDER_PRESETS: Record<AiProvider, AiProviderPreset> = {
  openai: {
    id: 'openai',
    label: 'OpenAI',
    description: 'GPT models from OpenAI. Best-known option, reliable tooling.',
    defaultModel: 'gpt-4o-mini',
    models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'gpt-4.1'],
    apiKeyPlaceholder: 'sk-…',
    docsUrl: 'https://platform.openai.com/api-keys',
  },
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic Claude',
    description: 'Claude models. Strong at long instructions and careful answers.',
    defaultModel: 'claude-3-5-haiku-latest',
    models: [
      'claude-3-5-haiku-latest',
      'claude-3-5-sonnet-latest',
      'claude-sonnet-4-20250514',
    ],
    apiKeyPlaceholder: 'sk-ant-…',
    docsUrl: 'https://console.anthropic.com/settings/keys',
  },
  gemini: {
    id: 'gemini',
    label: 'Google Gemini',
    description: 'Gemini models via the native Google AI Studio API.',
    defaultModel: 'gemini-2.0-flash',
    models: ['gemini-2.0-flash', 'gemini-2.5-flash', 'gemini-1.5-flash'],
    apiKeyPlaceholder: 'AIza…',
    docsUrl: 'https://aistudio.google.com/app/apikey',
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    description: 'One key for many providers. OpenAI-compatible API.',
    defaultModel: 'openai/gpt-4o-mini',
    models: [
      'openai/gpt-4o-mini',
      'anthropic/claude-3.5-haiku',
      'google/gemini-2.0-flash-001',
    ],
    apiKeyPlaceholder: 'sk-or-…',
    docsUrl: 'https://openrouter.ai/keys',
  },
  groq: {
    id: 'groq',
    label: 'Groq',
    description: 'Very fast OpenAI-compatible inference (Llama, Mixtral, …).',
    defaultModel: 'llama-3.3-70b-versatile',
    models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'],
    apiKeyPlaceholder: 'gsk_…',
    docsUrl: 'https://console.groq.com/keys',
  },
  custom: {
    id: 'custom',
    label: 'Custom / self-hosted',
    description:
      'Any OpenAI-compatible endpoint — Ollama, LM Studio, vLLM, Azure, etc.',
    defaultModel: 'llama3.1',
    models: [],
    requiresBaseUrl: true,
    apiKeyPlaceholder: 'API key (optional for local models)',
  },
};

export const AI_PROVIDERS: AiProvider[] = [
  'openai',
  'anthropic',
  'gemini',
  'openrouter',
  'groq',
  'custom',
];

export function isAiProvider(value: unknown): value is AiProvider {
  return typeof value === 'string' && (AI_PROVIDERS as string[]).includes(value);
}

export function getProviderPreset(provider: unknown): AiProviderPreset {
  return isAiProvider(provider)
    ? AI_PROVIDER_PRESETS[provider]
    : AI_PROVIDER_PRESETS.openai;
}

/** Currencies offered by the AI lead-capture settings. */
export const LEAD_CURRENCIES = ['INR', 'USD', 'EUR', 'GBP'] as const;
export type LeadCurrency = (typeof LEAD_CURRENCIES)[number];

export function normalizeLeadCurrency(value: unknown): LeadCurrency {
  const raw = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return (LEAD_CURRENCIES as readonly string[]).includes(raw)
    ? (raw as LeadCurrency)
    : 'INR';
}

export const AI_TONES = [
  {
    value: 'friendly',
    label: 'Friendly',
    hint: 'Warm, approachable, a little conversational.',
  },
  {
    value: 'professional',
    label: 'Professional',
    hint: 'Polished, formal, no slang.',
  },
  {
    value: 'casual',
    label: 'Casual',
    hint: 'Relaxed and short, like texting.',
  },
  {
    value: 'concise',
    label: 'Concise',
    hint: 'Answer first, minimum words, no small talk.',
  },
] as const;

export function toneInstruction(tone: string | null | undefined): string {
  switch (tone) {
    case 'professional':
      return 'Use a polished, professional tone. Avoid slang and emojis.';
    case 'casual':
      return 'Use a relaxed, casual tone, like texting a friendly colleague. Short sentences.';
    case 'concise':
      return 'Be extremely concise. Lead with the answer, skip pleasantries, no filler.';
    case 'friendly':
    default:
      return 'Use a warm, friendly tone. Sound human and approachable, but stay clear.';
  }
}
