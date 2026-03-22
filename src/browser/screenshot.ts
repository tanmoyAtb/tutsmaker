import fs from 'fs';
import path from 'path';
import type { Page } from 'playwright';

export interface ScreenshotResult {
  /** URL path served by Express, used in tutorial MDX */
  urlPath: string;
  /** base64-encoded PNG — pass directly to OpenAI vision messages */
  base64: string;
}

export async function takeScreenshot(
  page: Page,
  slug: string,
  stepIndex: number,
  suffix?: string,
): Promise<ScreenshotResult> {
  const dir = path.join('src', 'storage', slug, 'images');
  fs.mkdirSync(dir, { recursive: true });

  const filename = suffix
    ? `step-${String(stepIndex).padStart(2, '0')}-${suffix}.png`
    : `step-${String(stepIndex).padStart(2, '0')}.png`;

  const filePath = path.join(dir, filename);

  console.log(`[screenshot] saving ${filePath}...`);
  // scale: 'css' — 1px in screenshot = 1 CSS pixel, matches CDP coordinate space.
  // Without this, Retina displays (DPR=2) produce 2x images and LLM coordinates are off by 2x.
  const buffer = await page.screenshot({ path: filePath, fullPage: false, scale: 'css' });
  // PNG dimensions are at bytes 16-23 in the IHDR chunk — no external lib needed.
  // Log them to catch devicePixelRatio mismatches (Retina 2x = image 2x viewport = wrong coords).
  const imgW = buffer.readUInt32BE(16);
  const imgH = buffer.readUInt32BE(20);
  const viewport = page.viewportSize();
  console.log(`[screenshot] saved ${filePath} — image: ${imgW}×${imgH}, viewport: ${viewport?.width}×${viewport?.height}`);

  return {
    urlPath: `/storage/${slug}/images/${filename}`,
    base64: buffer.toString('base64'),
  };
}

export async function scrollToElementAndScreenshot(
  page: Page,
  slug: string,
  stepIndex: number,
  selector: string,
  suffix: string,
): Promise<ScreenshotResult> {
  console.log(`[screenshot] scrolling to element: ${selector}`);
  await page.locator(selector).scrollIntoViewIfNeeded().catch(() => {
    console.log(`[screenshot] scroll to element failed, taking viewport screenshot`);
  });

  return takeScreenshot(page, slug, stepIndex, suffix);
}
