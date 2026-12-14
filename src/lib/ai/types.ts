import type { AiProvider } from '@/types';

/** Roles understood by every provider adapter. */
export type ChatRole = 'user' | 'assistant';

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

/** Normalized result returned by every provider adapter. */
export interface AiCompletion {
  text: string;
  tokensIn: number;
  tokensOut: number;
}

/**
 * Settings resolved for server use. The encrypted `api_key` has already
 * been decrypted into `apiKey`; never serialize this object to a client.
 */
export interface ResolvedAiSettings {
  userId: string;
  isEnabled: boolean;
  provider: AiProvider;
  apiKey: string | null;
  model: string;
  baseUrl: string | null;
  systemPrompt: string;
  knowledgeBase: string;
  tone: string;
  replyDelayMs: number;
  maxRepliesPerConversationHour: number;
  dailyReplyCap: number;
  handoffKeywords: string[];
  handoffMessage: string | null;
  pauseOnHumanReply: boolean;
  /** Lead capture target (migration 028). */
  leadCreationEnabled: boolean;
  leadPipelineId: string | null;
  leadStageId: string | null;
  leadDefaultValue: number;
  leadCurrency: string;
}

export interface AiProviderRequest {
  provider: AiProvider;
  apiKey: string;
  model: string;
  baseUrl: string | null;
  system: string;
  history: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
}

export interface AiPromptHistoryRow {
  sender_type: string;
  content_text: string | null;
  created_at?: string | null;
}
