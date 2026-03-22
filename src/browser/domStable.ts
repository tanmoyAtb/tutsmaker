import type { Page } from 'playwright';

/**
 * Wait for the DOM to stop mutating — the most reliable signal that a React (or any SPA)
 * has finished rendering after navigation or user interaction.
 *
 * A MutationObserver watches the entire document. Every mutation resets a debounce timer.
 * Once the DOM is quiet for `stableMs` we resolve. A hard `timeoutMs` cap ensures we
 * never block indefinitely on apps with live data or animations.
 */
export async function waitForDomStable(
  page: Page,
  stableMs = 400,
  timeoutMs = 5000,
): Promise<void> {
  await page
    .waitForFunction(
      ([stable, timeout]: [number, number]) =>
        new Promise<boolean>((resolve) => {
          let timer: ReturnType<typeof setTimeout>;

          const done = () => {
            observer.disconnect();
            clearTimeout(timer);
            resolve(true);
          };

          const resetTimer = () => {
            clearTimeout(timer);
            timer = setTimeout(done, stable);
          };

          const observer = new MutationObserver(resetTimer);
          observer.observe(document.body, {
            subtree: true,
            childList: true,
            attributes: true,
            characterData: true,
          });

          setTimeout(done, timeout);
          resetTimer();
        }),
      [stableMs, timeoutMs] as [number, number],
      { timeout: timeoutMs + 1000 },
    )
    .catch(() => {});
}
