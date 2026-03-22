import type { ProviderName } from './llm/index';
import type { ImageQuality } from './llm/types';
import { inferProvider } from './llm/index';

export interface BrowserAgentConfig {
  model: string;
  llmProvider?: ProviderName;       // inferred from model name if omitted
  maxSteps?: number;                // default: 30
  headless?: boolean;               // default: false
  imageQuality?: ImageQuality;      // default: 'high'
  keepLastScreenshots?: number;     // default: 2
  mdxModel?: string;                // default: 'gemini-2.0-flash'
}

export interface ResolvedConfig {
  model: string;
  llmProvider: ProviderName;
  maxSteps: number;
  headless: boolean;
  imageQuality: ImageQuality;
  keepLastScreenshots: number;
  mdxModel: string;
}

export function resolveConfig(config: BrowserAgentConfig): ResolvedConfig {
  return {
    model:                config.model,
    llmProvider:          config.llmProvider ?? inferProvider(config.model),
    maxSteps:             config.maxSteps    ?? 30,
    headless:             config.headless    ?? false,
    imageQuality:         config.imageQuality         ?? 'high',
    keepLastScreenshots:  config.keepLastScreenshots  ?? 2,
    mdxModel:             config.mdxModel             ?? 'gemini-3-flash-preview',
  };
}
