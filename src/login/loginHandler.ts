import type { Page } from 'playwright';
import { TOOL_DEFINITIONS, executeTool, type ToolContext } from '../tools/index';
import { takeScreenshot } from '../browser/screenshot';
import { getAriaTree } from '../browser/a11y';
import { waitForDomStable } from '../browser/domStable';
import { createProvider, type LLMProvider } from '../llm/index';
import type { Message } from '../llm/types';
import { pruneImages } from '../llm/pruneImages';
import type { ResolvedConfig } from '../config';

const MAX_LOGIN_STEPS = 15;

function buildLoginSystemPrompt(credentials: Record<string, string>): string {
  const credentialKeys = Object.keys(credentials).join(', ');
  return `<role>
You are a browser automation agent. Your only goal is to log in to the web application.
</role>

<credentials>
The following credential variables are available: ${credentialKeys}.
Use %variableName% tokens when filling fields — never use the raw values.
For example: fill the email field with %email%, fill the password field with %password%.
</credentials>

<instructions>
At the start of each step you receive a screenshot and ARIA tree of the current page.
1. Find the login form fields (email, username, password, etc.) in the ARIA tree.
2. Use fillForm to fill all visible credential fields at once using %variable% tokens.
3. Submit the form (click Submit/Login button or press Enter).
4. If login is multi-step (email on one page, password on next), handle each step.
5. Once logged in (you see a dashboard, home page, or the login form is gone), call done.
6. If you see a loading spinner or skeleton in the screenshot, call wait() before acting.
7. If login fails after several attempts, call done with an error summary.
</instructions>

<rules>
- Never output raw credential values. Always use %variable% tokens.
- Call done as soon as login is confirmed. Do not explore the app.
</rules>`;
}

export async function handleLogin(
  page: Page,
  url: string,
  credentials: Record<string, string>,
  config: ResolvedConfig,
): Promise<void> {
  console.log(`[login] starting login flow for ${url}`);
  console.log(`[login] credentials keys: ${Object.keys(credentials).join(', ')}`);

  const provider: LLMProvider = createProvider(config.llmProvider, {
    model: config.model,
    imageQuality: config.imageQuality,
  });
  console.log(`[login] model: ${config.model} (${provider.providerName})`);

  const ctx: ToolContext = {
    page,
    slug: '_login',
    step: { value: 0 },
    variables: credentials,
    llmProvider: config.llmProvider,
  };

  const systemPrompt = buildLoginSystemPrompt(credentials);

  const messages: Message[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: `Log in to the application at: ${url}` },
  ];

  let loginCalls = 0, loginInputTokens = 0, loginOutputTokens = 0, loginCostUsd = 0;

  console.log(`[login] navigating to ${url}...`);
  await page.goto(url, { waitUntil: 'load', timeout: 30000 });
  await waitForDomStable(page, 500, 8000);
  console.log(`[login] page loaded: ${page.url()}`);

  for (let stepNum = 0; stepNum < MAX_LOGIN_STEPS; stepNum++) {
    console.log(`\n[login] step ${stepNum + 1}/${MAX_LOGIN_STEPS}`);

    await waitForDomStable(page, 300, 4000);
    const [shot, ariaContent] = await Promise.all([
      takeScreenshot(page, '_login', ctx.step.value),
      getAriaTree(page),
    ]);
    ctx.step.value++;

    messages.push({
      role: 'user',
      content: [
        { type: 'image', base64: shot.base64, mimeType: 'image/png' },
        {
          type: 'text',
          text: `URL: ${page.url()}\nViewport: 1280×800px — coordinates for click() must be in this range (x: 0–1280, y: 0–800).\n\nARIA tree:\n${ariaContent}\n\nIf you see a loading spinner, call wait() before acting.`,
        },
      ],
    });

    const response = await provider.chat(pruneImages(messages, config.keepLastScreenshots), TOOL_DEFINITIONS);

    loginCalls++;
    loginInputTokens  += response.usage.inputTokens;
    loginOutputTokens += response.usage.outputTokens;
    loginCostUsd      += response.usage.costUsd;
    console.log(`[cost] login step ${stepNum + 1}: ${response.usage.inputTokens}in + ${response.usage.outputTokens}out = $${response.usage.costUsd.toFixed(4)}`);

    messages.push(response.message);

    if (response.toolCalls.length === 0) {
      console.log(`[login] LLM responded without tool call: ${response.reasoning}`);
      break;
    }

    let isDone = false;
    for (const toolCall of response.toolCalls) {
      console.log(`[login] tool: ${toolCall.name}`, toolCall.args);

      const result = await executeTool(toolCall.name, toolCall.args, ctx);

      console.log(`[login] result:`, result);

      messages.push({
        role: 'tool',
        toolCallId: toolCall.id,
        toolName: toolCall.name,
        content: JSON.stringify(result),
      });

      if (toolCall.name === 'done') {
        isDone = true;
        console.log(`[login] login complete — ${result['summary']}`);
      }
    }

    if (isDone) {
      console.log(`[login] finished — current url: ${page.url()}`);
      break;
    }
  }

  console.log(`\n[cost] ── login total ───────────────────────────────────────`);
  console.log(`[cost] ${loginCalls} LLM calls — ${loginInputTokens.toLocaleString()} in + ${loginOutputTokens.toLocaleString()} out = $${loginCostUsd.toFixed(4)}`);
}
