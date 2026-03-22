// ── Content parts ─────────────────────────────────────────────────────────────

export interface TextPart {
  type: 'text';
  text: string;
}

export interface ImagePart {
  type: 'image';
  base64: string;
  mimeType: 'image/png' | 'image/jpeg';
}

export type ContentPart = TextPart | ImagePart;

// ── Messages ──────────────────────────────────────────────────────────────────

export interface SystemMessage {
  role: 'system';
  content: string;
}

export interface UserMessage {
  role: 'user';
  content: string | ContentPart[];
}

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /** Gemini thinking models attach this to functionCall parts; must be round-tripped in history. */
  thoughtSignature?: string;
}

export interface AssistantMessage {
  role: 'assistant';
  content?: string | undefined;
  toolCalls?: ToolCall[] | undefined;
  /** Raw provider-specific turn to replay verbatim in history (e.g. Gemini Content with thought_signature). */
  _rawProviderContent?: unknown;
}

export interface ToolResultMessage {
  role: 'tool';
  toolCallId: string;
  toolName: string;
  content: string;
}

export type Message = SystemMessage | UserMessage | AssistantMessage | ToolResultMessage;

// ── Tools ─────────────────────────────────────────────────────────────────────

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>; // JSON Schema object
}

// ── Usage & cost ──────────────────────────────────────────────────────────────

export interface LLMUsage {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

// ── Provider response ─────────────────────────────────────────────────────────

export interface LLMResponse {
  /** Tool calls the model wants to make. Empty array if none. */
  toolCalls: ToolCall[];
  /** Any text the model returned alongside tool calls. */
  reasoning: string;
  /** The assistant message to push back into conversation history. */
  message: AssistantMessage;
  /** Token counts and cost for this single call. */
  usage: LLMUsage;
}

// ── Image quality hint ────────────────────────────────────────────────────────

export type ImageQuality = 'high' | 'low';
