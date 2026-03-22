import {
  GoogleGenerativeAI,
  type Content,
  type Part,
  type Tool,
  type FunctionDeclaration,
  type FunctionCall,
  HarmCategory,
  HarmBlockThreshold,
} from "@google/generative-ai";
import type { Message, ToolDefinition, LLMResponse, LLMUsage } from "../types";
import type { LLMProvider, LLMProviderOptions } from "../LLMProvider";

// ── Pricing table (USD per million tokens) ────────────────────────────────────

const PRICING: Record<string, { input: number; output: number }> = {
  "gemini-3-flash-preview": { input: 0.5,    output: 3.0  },
  "gemini-2.5-flash":       { input: 0.15,   output: 0.6  },
  "gemini-2.5-pro":         { input: 1.25,   output: 10.0 },
  "gemini-2.0-flash-lite":  { input: 0.075,  output: 0.3  },
  "gemini-1.5-flash-8b":    { input: 0.0375, output: 0.15 },
  "gemini-1.5-flash":       { input: 0.075,  output: 0.3  },
  "gemini-1.5-pro":         { input: 1.25,   output: 5.0  },
};

function computeCost(
  model: string,
  inputTokens: number,
  outputTokens: number,
): number {
  const key =
    Object.keys(PRICING).find((k) => model.startsWith(k)) ?? "gemini-2.0-flash-lite";
  const pricing = PRICING[key]!;
  return (
    (inputTokens / 1_000_000) * pricing.input +
    (outputTokens / 1_000_000) * pricing.output
  );
}

// ── Message conversion: internal → Gemini ─────────────────────────────────────

function toGeminiParts(
  content: string | import("../types").ContentPart[],
): Part[] {
  if (typeof content === "string") return [{ text: content }];

  return content.map((part): Part => {
    if (part.type === "text") return { text: part.text };
    return {
      inlineData: {
        mimeType: part.mimeType,
        data: part.base64,
      },
    };
  });
}

function toGeminiContents(messages: Message[]): {
  systemInstruction: string | undefined;
  contents: Content[];
} {
  let systemInstruction: string | undefined;
  const raw: Content[] = [];

  for (const msg of messages) {
    if (msg.role === "system") {
      systemInstruction = msg.content;
      continue;
    }

    if (msg.role === "user") {
      raw.push({ role: "user", parts: toGeminiParts(msg.content) });
      continue;
    }

    if (msg.role === "assistant") {
      // Use the raw Gemini Content if available (preserves thought_signature etc.)
      if (msg._rawProviderContent) {
        raw.push(msg._rawProviderContent as Content);
        continue;
      }
      const parts: Part[] = [];
      if (msg.content) parts.push({ text: msg.content });
      if (msg.toolCalls) {
        for (const tc of msg.toolCalls) {
          const fc: Record<string, unknown> = { name: tc.name, args: tc.args };
          if (tc.thoughtSignature) fc["thought_signature"] = tc.thoughtSignature;
          parts.push({ functionCall: fc as unknown as FunctionCall });
        }
      }
      if (parts.length > 0) raw.push({ role: "model", parts });
      continue;
    }

    // tool result — Gemini expects functionResponse in user-role parts
    raw.push({
      role: "user",
      parts: [
        {
          functionResponse: {
            name: msg.toolName,
            response: { result: msg.content },
          },
        },
      ],
    });
  }

  // Gemini requires strict user/model alternation — merge consecutive same-role turns
  const contents: Content[] = [];
  for (const turn of raw) {
    const prev = contents.at(-1);
    if (prev && prev.role === turn.role) {
      prev.parts = [...prev.parts, ...turn.parts];
    } else {
      contents.push({ role: turn.role, parts: [...turn.parts] });
    }
  }

  return { systemInstruction, contents };
}

function toGeminiTools(tools: ToolDefinition[]): Tool[] {
  // Cast via unknown to satisfy exactOptionalPropertyTypes — parameters is always present in our ToolDefinition
  const functionDeclarations = tools.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  })) as unknown as FunctionDeclaration[];
  return [{ functionDeclarations }];
}

// ── Provider ──────────────────────────────────────────────────────────────────

export class GeminiProvider implements LLMProvider {
  readonly providerName = "google";
  readonly model: string;

  private readonly client: GoogleGenerativeAI;

  constructor(options: LLMProviderOptions) {
    this.model = options.model;
    this.client = new GoogleGenerativeAI(process.env.GEMINI_API_KEY ?? "");
  }

  async chat(
    messages: Message[],
    tools: ToolDefinition[],
  ): Promise<LLMResponse> {
    const { systemInstruction, contents } = toGeminiContents(messages);

    const genModel = this.client.getGenerativeModel({
      model: this.model,
      ...(systemInstruction ? { systemInstruction } : {}),
      ...(tools.length > 0 ? {
        tools: toGeminiTools(tools),
        toolConfig: { functionCallingConfig: { mode: "ANY" as never } },
      } : {}),
      safetySettings: [
        {
          category: HarmCategory.HARM_CATEGORY_HARASSMENT,
          threshold: HarmBlockThreshold.BLOCK_NONE,
        },
        {
          category: HarmCategory.HARM_CATEGORY_HATE_SPEECH,
          threshold: HarmBlockThreshold.BLOCK_NONE,
        },
        {
          category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT,
          threshold: HarmBlockThreshold.BLOCK_NONE,
        },
        {
          category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
          threshold: HarmBlockThreshold.BLOCK_NONE,
        },
      ],
    });

    // Use generateContent directly to bypass SDK's validateChatHistory,
    // which rejects functionResponse parts in user-role history messages.
    const result = await genModel.generateContent({ contents });
    const candidate = result.response.candidates?.[0];
    const parts = candidate?.content?.parts ?? [];

    // Extract tool calls and reasoning text from response parts
    const toolCalls = parts
      .filter(
        (p): p is Part & { functionCall: FunctionCall } =>
          "functionCall" in p && !!p.functionCall,
      )
      .map((p, i) => {
        const raw = p.functionCall as unknown as Record<string, unknown>;
        return {
          id: `gemini-${Date.now()}-${i}`,
          name: p.functionCall.name,
          args: p.functionCall.args as Record<string, unknown>,
          // thinking models attach thought_signature — must be round-tripped in history
          ...(raw["thought_signature"]
            ? { thoughtSignature: raw["thought_signature"] as string }
            : {}),
        };
      });

    const reasoning = parts
      .filter(
        (p): p is Part & { text: string } =>
          "text" in p && typeof p.text === "string",
      )
      .map((p) => p.text)
      .join("");

    const usageMeta = result.response.usageMetadata;
    const inputTokens = usageMeta?.promptTokenCount ?? 0;
    const outputTokens = usageMeta?.candidatesTokenCount ?? 0;

    const usage: LLMUsage = {
      inputTokens,
      outputTokens,
      costUsd: computeCost(this.model, inputTokens, outputTokens),
    };

    return {
      toolCalls,
      reasoning,
      message: {
        role: "assistant",
        content: reasoning || undefined,
        toolCalls,
        // Store raw Gemini Content so thought_signature is preserved in history round-trips
        _rawProviderContent: candidate?.content,
      },
      usage,
    };
  }
}
