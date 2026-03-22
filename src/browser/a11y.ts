import type { Page } from 'playwright';

const MAX_CHARS = 280_000; // ~70k tokens at 4 chars/token

export async function getAriaTree(page: Page): Promise<string> {
  console.log('[a11y] capturing aria snapshot...');

  const snapshot = await page.locator('html').ariaSnapshot();

  // Truncate if extremely large to avoid blowing LLM context
  const result =
    snapshot.length > MAX_CHARS
      ? snapshot.substring(0, MAX_CHARS) + '\n\n[CONTENT TRUNCATED]'
      : snapshot;

  console.log(`[a11y] snapshot captured (${result.length} chars)`);
  return result;
}
