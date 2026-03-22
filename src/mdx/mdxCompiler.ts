import fs from 'fs';
import path from 'path';
import type { RawSession } from '../agent/agentLoop';
import { createProvider } from '../llm/index';
import { inferProvider } from '../llm/index';
import type { ResolvedConfig } from '../config';

const SYSTEM_PROMPT = `You are a technical writer creating a step-by-step MDX tutorial from a browser automation session log.

The session log contains every action the agent took: clicks, form fills, navigation, etc.
Each step may have screenshot paths showing the state of the browser at that moment.

Write a clear, concise MDX tutorial with:
- An intro paragraph explaining what the tutorial covers
- Numbered steps — each step has a short heading, one or two sentences of instruction, and optionally a screenshot
- A brief conclusion

For screenshots: use this MDX image syntax — ![Step description](SCREENSHOT_PATH)
Only include a screenshot if the step has one in its "screenshots" array. Use the exact path provided.

Rules:
- Write in second person ("Click the...", "Enter your...", "Select...")
- Be concise — one or two sentences per step
- Skip steps that are just "waiting" or "reading the page structure" — only show meaningful user actions
- Group related small actions (like filling multiple fields) into one step if they logically belong together
- The tutorial should read naturally, like something a human would write
- Output raw MDX only — do NOT wrap in a code fence or add any markdown formatting around the entire document`;

export async function compileMdx(session: RawSession, config: ResolvedConfig): Promise<string> {
  console.log(`[mdx] compiling tutorial for slug: ${session.slug}`);

  const stepSummaries = session.steps
    .filter((s) => s.tool !== 'ariaTree' && s.tool !== 'wait')
    .map((s) => {
      const entry: Record<string, unknown> = {
        step: s.index + 1,
        tool: s.tool,
        args: s.args,
        success: s.result['success'],
        screenshots: s.screenshots,
      };
      if (s.reasoning) entry.reasoning = s.reasoning;
      if (s.tool === 'done') entry.summary = s.result['summary'];
      return entry;
    });

  const sessionContext = JSON.stringify(
    { url: session.url, prompt: session.prompt, steps: stepSummaries },
    null,
    2,
  );

  const userMessage = `Here is the session log:\n\n${sessionContext}\n\nWrite the MDX tutorial now.`;

  const mdxModel = config.mdxModel;
  const provider = createProvider(inferProvider(mdxModel), { model: mdxModel });
  console.log(`[mdx] calling ${mdxModel} (${provider.providerName})...`);

  const response = await provider.chat(
    [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: userMessage },
    ],
    [], // no tools — pure text generation
  );

  const { inputTokens, outputTokens, costUsd } = response.usage;
  console.log(`[mdx] ${inputTokens.toLocaleString()}in + ${outputTokens.toLocaleString()}out = $${costUsd.toFixed(4)}`);

  let mdxContent = response.reasoning || response.message.content || '';
  if (!mdxContent) throw new Error(`[mdx] ${mdxModel} returned empty content`);

  // Strip wrapping code fence if the model wrapped the output
  mdxContent = mdxContent.replace(/^```(?:mdx|markdown)?\n/, '').replace(/\n```$/, '').trim();

  console.log(`[mdx] generated ${mdxContent.length} chars`);

  const outputPath = path.join('src', 'storage', session.slug, 'tutorial.mdx');
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, mdxContent, 'utf8');

  console.log(`[mdx] saved to ${outputPath}`);
  return mdxContent;
}

// Convenience: load session from disk and compile
export async function compileMdxFromSlug(slug: string, config: ResolvedConfig): Promise<string> {
  const sessionPath = path.join('src', 'storage', slug, 'raw-session.json');
  if (!fs.existsSync(sessionPath)) {
    throw new Error(`No session found for slug: ${slug}`);
  }
  const session = JSON.parse(fs.readFileSync(sessionPath, 'utf8')) as RawSession;
  return compileMdx(session, config);
}
