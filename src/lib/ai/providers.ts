import type { AiProvider } from '@/types';
import type { AiCompletion, AiProviderRequest, ChatMessage } from './types';

const REQUEST_TIMEOUT_MS = 25_000;
const DEFAULT_MAX_TOKENS = 500;

const OPENAI_COMPATIBLE_BASES: Partial<Record<AiProvider, string>> = {
  openai: 'https://api.openai.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  groq: 'https://api.groq.com/openai/v1',
};

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`AI provider timed out after ${timeoutMs / 1000}s`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function readErrorBody(response: Response): Promise<string> {
  try {
    const text = await response.text();
    return text.slice(0, 800);
  } catch {
    return response.statusText;
  }
}

function normalizeContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && 'text' in part) {
          return String((part as { text?: unknown }).text ?? '');
        }
        return '';
      })
      .join('');
  }
  return '';
}

function toFiniteInt(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function resolveOpenAiBase(
  provider: AiProvider,
  baseUrl: string | null,
): string {
  if (provider === 'custom') {
    if (!baseUrl) {
      throw new Error('Custom provider needs a base URL (e.g. https://host/v1)');
    }
    return baseUrl.replace(/\/+$/, '');
  }
  const base = OPENAI_COMPATIBLE_BASES[provider];
  if (!base) throw new Error(`Provider ${provider} is not OpenAI-compatible`);
  return base;
}

/**
 * Dispatch to the configured provider. Every adapter returns the same
 * normalized shape so callers never branch on provider.
 */
export async function callAiProvider(
  req: AiProviderRequest,
): Promise<AiCompletion> {
  if (!req.apiKey && req.provider !== 'custom') {
    throw new Error('Missing AI API key');
  }
  switch (req.provider) {
    case 'openai':
    case 'openrouter':
    case 'groq':
    case 'custom':
      return callOpenAiCompatible(req);
    case 'anthropic':
      return callAnthropic(req);
    case 'gemini':
      return callGemini(req);
    default:
      throw new Error(`Unsupported AI provider: ${req.provider}`);
  }
}

function openAiHeaders(req: AiProviderRequest): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (req.apiKey) headers.Authorization = `Bearer ${req.apiKey}`;
  if (req.provider === 'openrouter') {
    // Optional attribution headers recommended by OpenRouter.
    headers['HTTP-Referer'] = 'https://github.com/ArnasDon/wacrm';
    headers['X-Title'] = 'wacrm';
  }
  return headers;
}

async function callOpenAiCompatible(
  req: AiProviderRequest,
): Promise<AiCompletion> {
  const base = resolveOpenAiBase(req.provider, req.baseUrl);
  const response = await fetchWithTimeout(`${base}/chat/completions`, {
    method: 'POST',
    headers: openAiHeaders(req),
    body: JSON.stringify({
      model: req.model,
      messages: [
        { role: 'system', content: req.system },
        ...req.history.map((m) => ({ role: m.role, content: m.content })),
      ],
      temperature: req.temperature ?? 0.6,
      max_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
    }),
  });

  if (!response.ok) {
    const body = await readErrorBody(response);
    throw new Error(`${req.provider} API error ${response.status}: ${body}`);
  }

  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: unknown } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  const text = normalizeContent(data.choices?.[0]?.message?.content).trim();
  if (!text) throw new Error(`${req.provider} returned an empty response`);
  return {
    text,
    tokensIn: toFiniteInt(data.usage?.prompt_tokens),
    tokensOut: toFiniteInt(data.usage?.completion_tokens),
  };
}

async function callAnthropic(req: AiProviderRequest): Promise<AiCompletion> {
  const response = await fetchWithTimeout('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': req.apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: req.model,
      system: req.system,
      messages: req.history.map((m) => ({
        role: m.role,
        content: m.content,
      })),
      max_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
      temperature: req.temperature ?? 0.6,
    }),
  });

  if (!response.ok) {
    const body = await readErrorBody(response);
    throw new Error(`anthropic API error ${response.status}: ${body}`);
  }

  const data = (await response.json()) as {
    content?: Array<{ type?: string; text?: string }>;
    usage?: { input_tokens?: number; output_tokens?: number };
  };
  const text = (data.content ?? [])
    .filter((block) => block?.type === 'text' && block.text)
    .map((block) => block.text as string)
    .join('\n')
    .trim();
  if (!text) throw new Error('anthropic returned an empty response');
  return {
    text,
    tokensIn: toFiniteInt(data.usage?.input_tokens),
    tokensOut: toFiniteInt(data.usage?.output_tokens),
  };
}

async function callGemini(req: AiProviderRequest): Promise<AiCompletion> {
  const model = req.model.replace(/^models\//, '');
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model,
  )}:generateContent?key=${encodeURIComponent(req.apiKey)}`;

  const response = await fetchWithTimeout(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: req.system }] },
      contents: req.history.map((m: ChatMessage) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      })),
      generationConfig: {
        temperature: req.temperature ?? 0.6,
        maxOutputTokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
      },
    }),
  });

  if (!response.ok) {
    const body = await readErrorBody(response);
    throw new Error(`gemini API error ${response.status}: ${body}`);
  }

  const data = (await response.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
      finishReason?: string;
    }>;
    promptFeedback?: { blockReason?: string };
    usageMetadata?: {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
    };
  };

  if (data.promptFeedback?.blockReason) {
    throw new Error(
      `gemini blocked the request: ${data.promptFeedback.blockReason}`,
    );
  }

  const text = (data.candidates?.[0]?.content?.parts ?? [])
    .map((part) => part?.text ?? '')
    .join('')
    .trim();
  if (!text) throw new Error('gemini returned an empty response');
  return {
    text,
    tokensIn: toFiniteInt(data.usageMetadata?.promptTokenCount),
    tokensOut: toFiniteInt(data.usageMetadata?.candidatesTokenCount),
  };
}
