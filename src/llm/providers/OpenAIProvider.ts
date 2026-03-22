import OpenAI from 'openai';
import type {
  Message,
  ToolDefinition,
  LLMResponse,
  LLMUsage,
  ImageQuality,
  ContentPart,
} from '../types';
import type { LLMProvider, LLMProviderOptions } from '../LLMProvider';

// ── Pricing table (USD per million tokens) ────────────────────────────────────

const PRICING: Record<string, { input: number; output: number }> = {
  'gpt-4o':              { input: 2.50,  output: 10.00 },
  'gpt-4o-mini':         { input: 0.15,  output: 0.60  },
  'gpt-4-turbo':         { input: 10.00, output: 30.00 },
  'o1':                  { input: 15.00, output: 60.00 },
  'o1-mini':             { input: 3.00,  output: 12.00 },
  'o3-mini':             { input: 1.10,  output: 4.40  },
};

function computeCost(model: string, inputTokens: number, outputTokens: number): number {
  const pricing = PRICING[model] ?? PRICING['gpt-4o']!;
  return (inputTokens / 1_000_000) * pricing.input
       + (outputTokens / 1_000_000) * pricing.output;
}

// ── Message conversion: internal → OpenAI ─────────────────────────────────────

function convertContentParts(
  parts: ContentPart[],
  imageQuality: ImageQuality,
): OpenAI.Chat.ChatCompletionContentPart[] {
  return parts.map((part) => {
    if (part.type === 'text') {
      return { type: 'text', text: part.text };
    }
    return {
      type: 'image_url',
      image_url: {
        url: `data:${part.mimeType};base64,${part.base64}`,
        detail: imageQuality,
      },
    };
  });
}

function toOpenAIMessages(
  messages: Message[],
  imageQuality: ImageQuality,
): OpenAI.Chat.ChatCompletionMessageParam[] {
  return messages.map((msg): OpenAI.Chat.ChatCompletionMessageParam => {
    if (msg.role === 'system') {
      return { role: 'system', content: msg.content };
    }

    if (msg.role === 'user') {
      if (typeof msg.content === 'string') {
        return { role: 'user', content: msg.content };
      }
      return { role: 'user', content: convertContentParts(msg.content, imageQuality) };
    }

    if (msg.role === 'assistant') {
      return {
        role: 'assistant',
        content: msg.content ?? null,
        ...(msg.toolCalls && msg.toolCalls.length > 0 ? {
        tool_calls: msg.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function' as const,
          function: { name: tc.name, arguments: JSON.stringify(tc.args) },
        })),
      } : {}),
      };
    }

    // tool result
    return {
      role: 'tool',
      tool_call_id: msg.toolCallId,
      content: msg.content,
    };
  });
}

function toOpenAITools(tools: ToolDefinition[]): OpenAI.Chat.ChatCompletionTool[] {
  return tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
}

// ── OpenAI response → internal ────────────────────────────────────────────────

function fromOpenAIResponse(
  message: OpenAI.Chat.ChatCompletionMessage,
  usage: OpenAI.CompletionUsage | undefined,
  model: string,
): LLMResponse {
  const toolCalls = (message.tool_calls ?? []).map((tc) => ({
    id: tc.id,
    name: tc.function.name,
    args: JSON.parse(tc.function.arguments) as Record<string, unknown>,
  }));

  const inputTokens = usage?.prompt_tokens ?? 0;
  const outputTokens = usage?.completion_tokens ?? 0;

  const llmUsage: LLMUsage = {
    inputTokens,
    outputTokens,
    costUsd: computeCost(model, inputTokens, outputTokens),
  };

  return {
    toolCalls,
    reasoning: message.content ?? '',
    message: {
      role: 'assistant',
      content: message.content ?? undefined,
      toolCalls,
    },
    usage: llmUsage,
  };
}

// ── Provider ──────────────────────────────────────────────────────────────────

export class OpenAIProvider implements LLMProvider {
  readonly providerName = 'openai';
  readonly model: string;

  private readonly client: OpenAI;
  private readonly imageQuality: ImageQuality;

  constructor(options: LLMProviderOptions) {
    this.model = options.model;
    this.imageQuality = options.imageQuality ?? 'high';
    this.client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  }

  async chat(messages: Message[], tools: ToolDefinition[]): Promise<LLMResponse> {
    const response = await this.client.chat.completions.create({
      model: this.model,
      messages: toOpenAIMessages(messages, this.imageQuality),
      ...(tools.length > 0 ? {
        tools: toOpenAITools(tools),
        tool_choice: 'required' as const,
      } : {}),
    });

    const message = response.choices[0]?.message;
    if (!message) throw new Error('[OpenAIProvider] empty response from API');

    return fromOpenAIResponse(message, response.usage, this.model);
  }
}
