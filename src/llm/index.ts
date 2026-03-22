import type { LLMProvider, LLMProviderOptions } from './LLMProvider';
import { OpenAIProvider } from './providers/OpenAIProvider';
import { GeminiProvider } from './providers/GeminiProvider';

export type { LLMProvider };
export type { Message, ToolDefinition, LLMResponse, LLMUsage, ImageQuality } from './types';

export type ProviderName = 'openai' | 'google' | 'anthropic';

export function createProvider(
  providerName: ProviderName,
  options: LLMProviderOptions,
): LLMProvider {
  switch (providerName) {
    case 'openai':
      return new OpenAIProvider(options);
    case 'google':
      return new GeminiProvider(options);
    case 'anthropic':
      throw new Error('AnthropicProvider not yet implemented');
    default:
      throw new Error(`Unknown provider: ${String(providerName)}`);
  }
}

/** Infer provider from model name shorthand (e.g. "gemini-2.0-flash" → "google") */
export function inferProvider(model: string): ProviderName {
  if (model.startsWith('gemini')) return 'google';
  if (model.startsWith('claude')) return 'anthropic';
  return 'openai';
}
