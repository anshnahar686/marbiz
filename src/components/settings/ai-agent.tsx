'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  Bot,
  Loader2,
  Save,
  Sparkles,
  ShieldCheck,
  Activity,
  CheckCircle2,
  XCircle,
  MinusCircle,
  Trash2,
  ExternalLink,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  AI_PROVIDERS,
  AI_PROVIDER_PRESETS,
  AI_TONES,
  getProviderPreset,
} from '@/lib/ai/presets';
import type { AiProvider, AiReplyLog, AiSettings } from '@/types';

type SaveBody = Record<string, unknown>;

function formatLogTime(value: string): string {
  try {
    return new Date(value).toLocaleString();
  } catch {
    return value;
  }
}

function statusBadge(status: AiReplyLog['status']) {
  if (status === 'success') {
    return (
      <Badge className="gap-1 border-emerald-500/30 bg-emerald-500/10 text-emerald-300">
        <CheckCircle2 className="size-3" />
        Sent
      </Badge>
    );
  }
  if (status === 'failed') {
    return (
      <Badge className="gap-1 border-red-500/30 bg-red-500/10 text-red-300">
        <XCircle className="size-3" />
        Failed
      </Badge>
    );
  }
  return (
    <Badge className="gap-1 border-slate-600 bg-slate-700/40 text-slate-300">
      <MinusCircle className="size-3" />
      Skipped
    </Badge>
  );
}

export function AiAgentSettings() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [logsLoading, setLogsLoading] = useState(true);

  const [isEnabled, setIsEnabled] = useState(false);
  const [provider, setProvider] = useState<AiProvider>('openai');
  const [model, setModel] = useState(AI_PROVIDER_PRESETS.openai.defaultModel);
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [hasApiKey, setHasApiKey] = useState(false);
  const [systemPrompt, setSystemPrompt] = useState('');
  const [knowledgeBase, setKnowledgeBase] = useState('');
  const [tone, setTone] = useState('friendly');
  const [replyDelay, setReplyDelay] = useState(0);
  const [maxPerHour, setMaxPerHour] = useState(10);
  const [dailyCap, setDailyCap] = useState(200);
  const [keywords, setKeywords] = useState('');
  const [handoffMessage, setHandoffMessage] = useState('');
  const [pauseOnHuman, setPauseOnHuman] = useState(true);

  const [testMessage, setTestMessage] = useState('');
  const [testReply, setTestReply] = useState<string | null>(null);

  const [logs, setLogs] = useState<AiReplyLog[]>([]);

  const preset = useMemo(() => getProviderPreset(provider), [provider]);

  const applySettings = useCallback((s: AiSettings) => {
    setIsEnabled(!!s.is_enabled);
    setProvider(s.provider ?? 'openai');
    setModel(
      s.model || getProviderPreset(s.provider).defaultModel,
    );
    setBaseUrl(s.base_url ?? '');
    setHasApiKey(!!s.has_api_key);
    setApiKey('');
    setSystemPrompt(s.system_prompt ?? '');
    setKnowledgeBase(s.knowledge_base ?? '');
    setTone(s.tone ?? 'friendly');
    setReplyDelay(s.reply_delay_ms ?? 0);
    setMaxPerHour(s.max_replies_per_conversation_hour ?? 10);
    setDailyCap(s.daily_reply_cap ?? 200);
    setKeywords((s.handoff_keywords ?? []).join(', '));
    setHandoffMessage(s.handoff_message ?? '');
    setPauseOnHuman(s.pause_on_human_reply !== false);
  }, []);

  const loadLogs = useCallback(async () => {
    try {
      const res = await fetch('/api/ai/logs');
      const json = await res.json().catch(() => ({}));
      if (res.ok) setLogs((json.logs as AiReplyLog[]) ?? []);
    } catch {
      // Activity is informational; ignore network failures.
    } finally {
      setLogsLoading(false);
    }
  }, []);

  const loadSettings = useCallback(async () => {
    try {
      const res = await fetch('/api/ai/config');
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || 'Failed to load AI settings');
      applySettings(json.settings as AiSettings);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load AI settings');
    } finally {
      setLoading(false);
    }
  }, [applySettings]);

  useEffect(() => {
    // Fetch-on-mount. Both loaders only update state after their network
    // awaits resolve; the rule flags the call conservatively because the
    // functions contain setState calls.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadSettings();
    loadLogs();
  }, [loadSettings, loadLogs]);

  const onProviderChange = (value: string) => {
    const next = (AI_PROVIDERS as string[]).includes(value)
      ? (value as AiProvider)
      : 'openai';
    setProvider(next);
    setModel(getProviderPreset(next).defaultModel);
  };

  const onSave = async () => {
    if (!model.trim()) {
      toast.error('Choose a model first');
      return;
    }
    if (preset.requiresBaseUrl && !baseUrl.trim()) {
      toast.error('This provider needs a base URL');
      return;
    }

    setSaving(true);
    try {
      const body: SaveBody = {
        is_enabled: isEnabled,
        provider,
        model: model.trim(),
        base_url: baseUrl.trim() || null,
        system_prompt: systemPrompt,
        knowledge_base: knowledgeBase,
        tone,
        reply_delay_ms: replyDelay,
        max_replies_per_conversation_hour: maxPerHour,
        daily_reply_cap: dailyCap,
        handoff_keywords: keywords
          .split(/[,\n]/)
          .map((k) => k.trim())
          .filter(Boolean),
        handoff_message: handoffMessage.trim() || null,
        pause_on_human_reply: pauseOnHuman,
      };
      if (apiKey.trim()) body.api_key = apiKey.trim();

      const res = await fetch('/api/ai/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || 'Failed to save AI settings');

      applySettings(json.settings as AiSettings);
      toast.success('AI settings saved');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save');
    } finally {
      setSaving(false);
    }
  };

  const onClearKey = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/ai/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: null }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || 'Failed to clear API key');
      setHasApiKey(false);
      setApiKey('');
      toast.success('API key removed');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to clear key');
    } finally {
      setSaving(false);
    }
  };

  const onTest = async () => {
    setTesting(true);
    setTestReply(null);
    try {
      const res = await fetch('/api/ai/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          testMessage.trim() ? { message: testMessage.trim() } : {},
        ),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || 'AI test failed');
      setTestReply(json.reply as string);
      toast.success(`Reply received in ${json.latency_ms}ms`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'AI test failed');
    } finally {
      setTesting(false);
    }
  };

  if (loading) {
    return (
      <Card className="bg-slate-900/40 border-slate-800">
        <CardContent className="flex items-center justify-center gap-2 py-12 text-sm text-slate-400">
          <Loader2 className="size-4 animate-spin" />
          Loading AI settings…
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <Card className="bg-slate-900/40 border-slate-800">
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1">
              <CardTitle className="flex items-center gap-2 text-white">
                <Bot className="size-5 text-primary" />
                AI Agent
                <Badge
                  className={
                    isEnabled
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                      : 'border-slate-600 bg-slate-700/40 text-slate-300'
                  }
                >
                  {isEnabled ? 'Enabled' : 'Disabled'}
                </Badge>
              </CardTitle>
              <CardDescription className="max-w-2xl text-slate-400">
                When enabled, the AI answers inbound WhatsApp messages that no
                Flow has consumed. Structured Flows always take priority. Agents
                can pause the AI for any conversation from the inbox header.
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs text-slate-400">
                {isEnabled ? 'On' : 'Off'}
              </span>
              <Switch
                checked={isEnabled}
                onCheckedChange={(v) => setIsEnabled(!!v)}
                aria-label="Enable AI auto-reply"
              />
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-2 text-xs text-slate-500">
          <p className="flex items-start gap-2">
            <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-primary" />
            Replies are customer-initiated, so they stay inside WhatsApp&apos;s
            24-hour service window. You remain responsible for complying with
            the WhatsApp Business Messaging Policy.
          </p>
        </CardContent>
      </Card>

      <Card className="bg-slate-900/40 border-slate-800">
        <CardHeader>
          <CardTitle className="text-white">Provider &amp; API key</CardTitle>
          <CardDescription className="text-slate-400">
            Each account stores its own key, encrypted at rest with your
            ENCRYPTION_KEY.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label className="text-slate-200">Provider</Label>
              <Select value={provider} onValueChange={(v) => v && onProviderChange(v)}>
                <SelectTrigger className="w-full bg-slate-800">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="border-slate-700 bg-slate-800">
                  {AI_PROVIDERS.map((id) => (
                    <SelectItem key={id} value={id}>
                      {AI_PROVIDER_PRESETS[id].label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-slate-500">{preset.description}</p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="ai-model" className="text-slate-200">
                Model
              </Label>
              <Input
                id="ai-model"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder={preset.defaultModel}
                list="ai-model-suggestions"
                disabled={saving}
              />
              <datalist id="ai-model-suggestions">
                {preset.models.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
              <p className="text-xs text-slate-500">
                Any model ID the provider accepts.
              </p>
            </div>
          </div>

          {preset.requiresBaseUrl && (
            <div className="space-y-2">
              <Label htmlFor="ai-base-url" className="text-slate-200">
                Base URL
              </Label>
              <Input
                id="ai-base-url"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://my-ollama-host/v1"
                disabled={saving}
              />
              <p className="text-xs text-slate-500">
                OpenAI-compatible endpoint ending in <code>/v1</code>.
              </p>
            </div>
          )}

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor="ai-api-key" className="text-slate-200">
                API key
              </Label>
              {hasApiKey && (
                <Badge className="border-emerald-500/30 bg-emerald-500/10 text-emerald-300">
                  Key saved
                </Badge>
              )}
            </div>
            <div className="flex gap-2">
              <Input
                id="ai-api-key"
                type="password"
                autoComplete="off"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={
                  hasApiKey
                    ? 'Leave blank to keep the current key'
                    : preset.apiKeyPlaceholder
                }
                disabled={saving}
              />
              {hasApiKey && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={onClearKey}
                  disabled={saving}
                  className="shrink-0 text-slate-400 hover:text-red-300"
                >
                  <Trash2 className="size-4" />
                  Remove
                </Button>
              )}
            </div>
            {preset.docsUrl && (
              <a
                href={preset.docsUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
              >
                Get a {preset.label} key
                <ExternalLink className="size-3" />
              </a>
            )}
          </div>

          <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-4">
            <div className="mb-3 flex items-center gap-2 text-sm font-medium text-slate-200">
              <Sparkles className="size-4 text-primary" />
              Test the connection
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                value={testMessage}
                onChange={(e) => setTestMessage(e.target.value)}
                placeholder="Optional test question — e.g. What are your opening hours?"
                disabled={testing}
              />
              <Button
                type="button"
                variant="outline"
                onClick={onTest}
                disabled={testing}
                className="shrink-0"
              >
                {testing ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    Testing…
                  </>
                ) : (
                  'Send test'
                )}
              </Button>
            </div>
            {testReply && (
              <div className="mt-3 rounded-md border border-slate-700 bg-slate-800/80 p-3 text-sm text-slate-200 whitespace-pre-wrap">
                {testReply}
              </div>
            )}
            <p className="mt-2 text-xs text-slate-500">
              Save your key first — the test uses the stored settings.
            </p>
          </div>
        </CardContent>
      </Card>

      <Card className="bg-slate-900/40 border-slate-800">
        <CardHeader>
          <CardTitle className="text-white">Business context</CardTitle>
          <CardDescription className="text-slate-400">
            The AI answers only from what you write here. Anything missing is
            handed to a human instead of guessed.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="space-y-2">
            <Label htmlFor="ai-system-prompt" className="text-slate-200">
              Business description &amp; instructions
            </Label>
            <Textarea
              id="ai-system-prompt"
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              rows={6}
              placeholder={
                'What does the business do?\nWhere are you located?\nOpening hours?\nServices or products?\nAnything the assistant must never say?'
              }
              disabled={saving}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="ai-knowledge" className="text-slate-200">
              FAQ / knowledge base
            </Label>
            <Textarea
              id="ai-knowledge"
              value={knowledgeBase}
              onChange={(e) => setKnowledgeBase(e.target.value)}
              rows={8}
              placeholder={
                'Q: Do you deliver?\nA: Yes, within 10 km of the shop, 2–4 hours.\n\nQ: What is the return policy?\nA: Unused items can be returned within 14 days with a receipt.'
              }
              disabled={saving}
            />
            <p className="text-xs text-slate-500">
              Plain text. Keep prices and policies here so the AI has exact
              wording to use.
            </p>
          </div>

          <div className="space-y-2 sm:max-w-xs">
            <Label className="text-slate-200">Tone</Label>
            <Select
              value={tone}
              onValueChange={(v) => setTone(v ?? 'friendly')}
            >
              <SelectTrigger className="w-full bg-slate-800">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="border-slate-700 bg-slate-800">
                {AI_TONES.map((t) => (
                  <SelectItem key={t.value} value={t.value}>
                    {t.label} — {t.hint}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      <Card className="bg-slate-900/40 border-slate-800">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-white">
            <ShieldCheck className="size-4 text-primary" />
            Handoff &amp; guardrails
          </CardTitle>
          <CardDescription className="text-slate-400">
            Keep the bot on a leash: human handoff, spend caps, and reply
            pacing.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="space-y-2">
            <Label htmlFor="ai-handoff-keywords" className="text-slate-200">
              Handoff keywords
            </Label>
            <Input
              id="ai-handoff-keywords"
              value={keywords}
              onChange={(e) => setKeywords(e.target.value)}
              placeholder="human, agent, representative, talk to a person"
              disabled={saving}
            />
            <p className="text-xs text-slate-500">
              Comma-separated. When a customer uses one, the AI pauses for that
              conversation and leaves a note for the team.
            </p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="ai-handoff-message" className="text-slate-200">
              Handoff message (optional)
            </Label>
            <Textarea
              id="ai-handoff-message"
              value={handoffMessage}
              onChange={(e) => setHandoffMessage(e.target.value)}
              rows={2}
              placeholder="Sure — let me connect you with a team member. They'll reply here shortly."
              disabled={saving}
            />
          </div>

          <div className="flex items-start justify-between gap-4 rounded-lg border border-slate-800 bg-slate-900/60 p-4">
            <div>
              <p className="text-sm font-medium text-slate-200">
                Pause AI when a human replies
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                Prevents the bot from talking over an agent. Resume it per
                conversation from the inbox header.
              </p>
            </div>
            <Switch
              checked={pauseOnHuman}
              onCheckedChange={(v) => setPauseOnHuman(!!v)}
              aria-label="Pause AI when a human replies"
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-2">
              <Label htmlFor="ai-delay" className="text-slate-200">
                Reply delay (ms)
              </Label>
              <Input
                id="ai-delay"
                type="number"
                min={0}
                max={10000}
                step={250}
                value={replyDelay}
                onChange={(e) => setReplyDelay(Number(e.target.value))}
                disabled={saving}
              />
              <p className="text-xs text-slate-500">0 = instant.</p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="ai-per-hour" className="text-slate-200">
                Max replies / chat / hour
              </Label>
              <Input
                id="ai-per-hour"
                type="number"
                min={1}
                max={1000}
                value={maxPerHour}
                onChange={(e) => setMaxPerHour(Number(e.target.value))}
                disabled={saving}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="ai-daily-cap" className="text-slate-200">
                Daily reply cap
              </Label>
              <Input
                id="ai-daily-cap"
                type="number"
                min={1}
                max={100000}
                value={dailyCap}
                onChange={(e) => setDailyCap(Number(e.target.value))}
                disabled={saving}
              />
            </div>
          </div>
        </CardContent>
      </Card>

      <div className="flex justify-end">
        <Button onClick={onSave} disabled={saving}>
          {saving ? (
            <>
              <Loader2 className="size-4 animate-spin" />
              Saving…
            </>
          ) : (
            <>
              <Save className="size-4" />
              Save AI settings
            </>
          )}
        </Button>
      </div>

      <Card className="bg-slate-900/40 border-slate-800">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-white">
            <Activity className="size-4 text-primary" />
            Recent activity
          </CardTitle>
          <CardDescription className="text-slate-400">
            The last 50 reply attempts. Failures never message the customer.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {logsLoading ? (
            <div className="flex items-center justify-center gap-2 py-6 text-sm text-slate-400">
              <Loader2 className="size-4 animate-spin" />
              Loading activity…
            </div>
          ) : logs.length === 0 ? (
            <p className="py-6 text-center text-sm text-slate-500">
              No AI replies yet. Once the agent answers a message it will show
              up here.
            </p>
          ) : (
            <div className="space-y-2">
              {logs.map((log) => (
                <div
                  key={log.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-2"
                >
                  <div className="flex items-center gap-2">
                    {statusBadge(log.status)}
                    <span className="text-xs text-slate-300">
                      {log.model ?? '—'}
                    </span>
                    {log.error && (
                      <span className="max-w-xl truncate text-xs text-slate-500">
                        {log.error}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-3 text-xs text-slate-500">
                    {typeof log.tokens_in === 'number' && (
                      <span>
                        {log.tokens_in + (log.tokens_out ?? 0)} tokens
                      </span>
                    )}
                    {typeof log.latency_ms === 'number' && (
                      <span>{log.latency_ms}ms</span>
                    )}
                    <span>{formatLogTime(log.created_at)}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
