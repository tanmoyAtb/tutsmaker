import { chromium, Browser, BrowserContext, Page } from 'playwright';

export interface BrowserSession {
  browser: Browser;
  context: BrowserContext;
  page: Page;
}

export async function launchBrowser(headless = false): Promise<BrowserSession> {
  console.log(`[browser] launching Chromium (${headless ? 'headless' : 'headed'})...`);

  const browser = await chromium.launch({ headless });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1, // force 1x — prevents Retina 2x screenshots mismatching CDP CSS coords
  });
  const page = await context.newPage();

  // Lock DPR at the CDP level too — same as Stagehand's setDeviceMetricsOverride call.
  // Playwright's deviceScaleFactor in newContext handles most cases, but the CDP override
  // ensures the emulation is also set at the protocol level for headed Chrome on Retina.
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.detach();

  console.log('[browser] browser ready');
  return { browser, context, page };
}

export async function closeBrowser(session: BrowserSession): Promise<void> {
  console.log('[browser] closing browser...');
  await session.browser.close();
  console.log('[browser] browser closed');
}
