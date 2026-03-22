import type { Message, ToolDefinition, LLMResponse, ImageQuality } from './types';

export interface LLMProviderOptions {
  model: string;
  imageQuality?: ImageQuality;
}

/**
 * Common interface all LLM providers must implement.
 * Providers own all format conversion, image detail mapping, and cost computation.
 * The agent loop and login handler are completely provider-agnostic.
 */
export interface LLMProvider {
  readonly model: string;
  readonly providerName: string;

  chat(messages: Message[], tools: ToolDefinition[]): Promise<LLMResponse>;
}
