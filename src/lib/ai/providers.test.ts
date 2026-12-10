import { afterEach, describe, expect, it, vi } from 'vitest';
import { callAiProvider } from './providers';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const BASE = {
  apiKey: 'sk-test',
  model: 'test-model',
  baseUrl: null,
  system: 'You are a helpful assistant.',
  history: [{ role: 'user' as const, content: 'Hello' }],
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('callAiProvider — OpenAI-compatible', () => {
  it('posts to the OpenAI chat completions endpoint and normalises usage', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        choices: [{ message: { content: '  Hi there  ' } }],
        usage: { prompt_tokens: 12, completion_tokens: 4 },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await callAiProvider({
      ...BASE,
      provider: 'openai',
    });

    expect(result).toEqual({ text: 'Hi there', tokensIn: 12, tokensOut: 4 });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect((init.headers as Record<string, string>).Authorization).toBe(
      'Bearer sk-test',
    );
    const body = JSON.parse(String(init.body));
    expect(body.messages[0]).toEqual({
      role: 'system',
      content: BASE.system,
    });
    expect(body.messages[1]).toEqual({ role: 'user', content: 'Hello' });
  });

  it('uses the supplied base URL for a custom provider', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        choices: [{ message: { content: 'ok' } }],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await callAiProvider({
      ...BASE,
      provider: 'custom',
      baseUrl: 'http://localhost:11434/v1/',
    });

    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    expect(url).toBe('http://localhost:11434/v1/chat/completions');
  });

  it('throws when a custom provider has no base URL', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({})),
    );
    await expect(
      callAiProvider({ ...BASE, provider: 'custom', baseUrl: null }),
    ).rejects.toThrow(/base URL/i);
  });

  it('throws when no API key is supplied for a hosted provider', async () => {
    await expect(
      callAiProvider({ ...BASE, provider: 'openai', apiKey: '' }),
    ).rejects.toThrow(/Missing AI API key/);
  });

  it('surfaces provider errors with status and body', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ error: { message: 'bad key' } }, 401),
      ),
    );
    await expect(
      callAiProvider({ ...BASE, provider: 'openai' }),
    ).rejects.toThrow(/openai API error 401/);
  });
});

describe('callAiProvider — Anthropic', () => {
  it('sends the x-api-key header, system prompt and text blocks', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        content: [{ type: 'text', text: 'Hello from Claude' }],
        usage: { input_tokens: 7, output_tokens: 3 },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await callAiProvider({
      ...BASE,
      provider: 'anthropic',
    });

    expect(result).toEqual({
      text: 'Hello from Claude',
      tokensIn: 7,
      tokensOut: 3,
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    const headers = init.headers as Record<string, string>;
    expect(headers['x-api-key']).toBe('sk-test');
    expect(headers['anthropic-version']).toBe('2023-06-01');
    const body = JSON.parse(String(init.body));
    expect(body.system).toBe(BASE.system);
  });
});

describe('callAiProvider — Gemini', () => {
  it('uses the native endpoint and maps assistant→model', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        candidates: [{ content: { parts: [{ text: 'Gemini says hi' }] } }],
        usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2 },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await callAiProvider({
      ...BASE,
      provider: 'gemini',
      history: [
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: 'Hello' },
      ],
    });

    expect(result).toEqual({
      text: 'Gemini says hi',
      tokensIn: 5,
      tokensOut: 2,
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toContain('generativelanguage.googleapis.com');
    expect(url).toContain('models/test-model:generateContent');
    expect(url).toContain('key=sk-test');
    const body = JSON.parse(String(init.body));
    expect(body.systemInstruction.parts[0].text).toBe(BASE.system);
    expect(body.contents[1].role).toBe('model');
  });
});
