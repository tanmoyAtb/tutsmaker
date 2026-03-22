import fs from 'fs';
import path from 'path';
import type { Page } from 'playwright';
import { TOOL_DEFINITIONS, executeTool, type ToolContext } from '../tools/index';
import { takeScreenshot } from '../browser/screenshot';
import { getAriaTree } from '../browser/a11y';
import { waitForDomStable } from '../browser/domStable';
import { buildAgentSystemPrompt } from './systemPrompt';
import { createProvider, type LLMProvider } from '../llm/index';
import type { Message, LLMUsage } from '../llm/types';
import { pruneImages } from '../llm/pruneImages';
import type { ResolvedConfig } from '../config';

export interface SessionStep {
  index: number;
  tool: string;
  args: Record<string, unknown>;
  result: Record<string, unknown>;
  screenshots: string[];
  reasoning: string;
  usage: LLMUsage;
}

export interface SessionUsage {
  llmCalls: number;
  inputTokens: number;
  outputTokens: number;
  totalCostUsd: number;
}

export interface RawSession {
  slug: string;
  url: string;
  prompt: string;
  createdAt: string;
  config: ResolvedConfig;
  usage: SessionUsage;
  steps: SessionStep[];
}

async function observe(
  page: Page,
  slug: string,
  step: { value: number },
  messages: Message[],
): Promise<string> {
  await waitForDomStable(page, 300, 4000);

  const [shot, ariaContent] = await Promise.all([
    takeScreenshot(page, slug, step.value),
    getAriaTree(page),
  ]);

  const pageUrl = page.url();
  console.log(`[observe] url=${pageUrl} aria=${ariaContent.length}chars`);

  messages.push({
    role: 'user',
    content: [
      { type: 'image', base64: shot.base64, mimeType: 'image/png' },
      {
        type: 'text',
        text: `URL: ${pageUrl}\nViewport: 1280×800px — coordinates for click() must be in this range (x: 0–1280, y: 0–800).\n\nARIA tree:\n${ariaContent}\n\nIf you see a loading spinner or skeleton, call wait() before acting.`,
      },
    ],
  });

  return shot.urlPath;
}

export async function runAgentLoop(
  page: Page,
  slug: string,
  url: string,
  prompt: string,
  credentials: Record<string, string>,
  config: ResolvedConfig,
): Promise<RawSession> {
  console.log(`\n[agent] starting agent loop`);
  console.log(`[agent] slug: ${slug}`);
  console.log(`[agent] prompt: ${prompt}`);

  const provider: LLMProvider = createProvider(config.llmProvider, {
    model: config.model,
    imageQuality: config.imageQuality,
  });
  console.log(`[agent] model: ${config.model} (${provider.providerName})`);

  const step = { value: 0 };
  const ctx: ToolContext = { page, slug, step, variables: credentials, llmProvider: config.llmProvider };

  const totalUsage: SessionUsage = { llmCalls: 0, inputTokens: 0, outputTokens: 0, totalCostUsd: 0 };

  const session: RawSession = {
    slug,
    url,
    prompt,
    createdAt: new Date().toISOString(),
    config,
    usage: totalUsage,
    steps: [],
  };

  const systemPrompt = buildAgentSystemPrompt(url, prompt, credentials);

  const messages: Message[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: prompt },
  ];

  for (let loopStep = 0; loopStep < config.maxSteps; loopStep++) {
    console.log(`\n[agent] ── step ${loopStep + 1}/${config.maxSteps} ──────────────────────`);

    const observeScreenshotUrl = await observe(page, slug, step, messages);
    step.value++;

    const response = await provider.chat(pruneImages(messages, config.keepLastScreenshots), TOOL_DEFINITIONS);

    // Accumulate usage
    totalUsage.llmCalls++;
    totalUsage.inputTokens  += response.usage.inputTokens;
    totalUsage.outputTokens += response.usage.outputTokens;
    totalUsage.totalCostUsd += response.usage.costUsd;
    console.log(`[cost] step ${loopStep + 1}: ${response.usage.inputTokens}in + ${response.usage.outputTokens}out = $${response.usage.costUsd.toFixed(4)} | total: $${totalUsage.totalCostUsd.toFixed(4)}`);

    const reasoning = response.reasoning;
    if (reasoning) console.log(`[agent] reasoning: ${reasoning}`);

    messages.push(response.message);

    if (response.toolCalls.length === 0) {
      console.log('[agent] no tool calls — stopping');
      break;
    }

    let isDone = false;
    let firstActionInRound = true;

    for (const toolCall of response.toolCalls) {
      console.log(`[agent] tool: ${toolCall.name}`, JSON.stringify(toolCall.args));

      const result = await executeTool(toolCall.name, toolCall.args, ctx);

      const screenshots = firstActionInRound ? [observeScreenshotUrl] : [];
      firstActionInRound = false;

      session.steps.push({
        index: session.steps.length,
        tool: toolCall.name,
        args: toolCall.args,
        result: result as Record<string, unknown>,
        screenshots,
        reasoning,
        usage: response.usage,
      });

      console.log(`[agent] tool result:`, JSON.stringify(result));

      messages.push({
        role: 'tool',
        toolCallId: toolCall.id,
        toolName: toolCall.name,
        content: JSON.stringify(result),
      });

      if (toolCall.name === 'done') {
        isDone = true;
        console.log(`\n[agent] ✓ task complete — ${result['summary']}`);
      }
    }

    if (isDone) break;
  }

  console.log(`\n[cost] ── agent total ───────────────────────────────────────`);
  console.log(`[cost] ${totalUsage.llmCalls} LLM calls — ${totalUsage.inputTokens.toLocaleString()} in + ${totalUsage.outputTokens.toLocaleString()} out = $${totalUsage.totalCostUsd.toFixed(4)}`);

  await saveSession(session);
  return session;
}

async function saveSession(session: RawSession): Promise<void> {
  const dir = path.join('src', 'storage', session.slug);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, 'raw-session.json');
  fs.writeFileSync(filePath, JSON.stringify(session, null, 2), 'utf8');
  console.log(`[agent] session saved to ${filePath}`);
}
