import type { Page } from 'playwright';
import type { ToolDefinition } from '../llm/types';
import { waitForDomStable } from '../browser/domStable';

export interface ToolContext {
  page: Page;
  slug: string;
  step: { value: number };
  variables: Record<string, string>;
  llmProvider?: string;
}

// ── Tool definitions ──────────────────────────────────────────────────────────

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: 'click',
    description:
      'Click an element. Two modes — choose based on what you observe:\n' +
      '• COORDINATE mode (preferred): provide x+y when the element is visible in the screenshot. ' +
      'Read the pixel position from the screenshot and pass it directly. Works for any element including custom components and portal-rendered dropdowns.\n' +
      '• ARIA mode (fallback): provide role+name when the element is in the ARIA tree but not visible on screen (e.g. it needs scrolling to reach). ' +
      'If the element is off-screen, prefer calling scroll() first, then click by coordinates on the next step.',
    parameters: {
      type: 'object',
      properties: {
        x: { type: 'number', description: 'X pixel coordinate from the screenshot (coordinate mode)' },
        y: { type: 'number', description: 'Y pixel coordinate from the screenshot (coordinate mode)' },
        role: { type: 'string', description: 'ARIA role — only for ARIA fallback mode. Examples: button, link, checkbox' },
        name: { type: 'string', description: 'ARIA accessible name — only for ARIA fallback mode.' },
      },
    },
  },
  {
    name: 'fill',
    description:
      'Type a value into a single input field by its ARIA role and name. ' +
      'Use for a single field. For multiple fields at once, use fillForm instead.',
    parameters: {
      type: 'object',
      properties: {
        role: { type: 'string', description: 'ARIA role of the field as shown in ariaTree. Usually: textbox, searchbox, spinbutton' },
        name: { type: 'string', description: 'Accessible name of the field as shown in ariaTree. Examples: "Email address", "Store name"' },
        value: { type: 'string', description: 'Value to type. Use %variable% tokens for credentials (e.g. %email%, %password%).' },
      },
      required: ['role', 'name', 'value'],
    },
  },
  {
    name: 'select',
    description:
      'Select an option from a dropdown. Works for both native <select> elements and custom dropdowns. ' +
      'For custom dropdowns: clicks to open, then clicks the option.',
    parameters: {
      type: 'object',
      properties: {
        role: { type: 'string', description: 'ARIA role of the dropdown as shown in ariaTree. Usually: combobox, listbox' },
        name: { type: 'string', description: 'Accessible name of the dropdown as shown in ariaTree.' },
        option: { type: 'string', description: 'The option text to select.' },
      },
      required: ['role', 'name', 'option'],
    },
  },
  {
    name: 'fillForm',
    description:
      'Fill multiple form fields at once. Prefer this over multiple fill calls when filling a form. Supports %variable% tokens.',
    parameters: {
      type: 'object',
      properties: {
        fields: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            properties: {
              role: { type: 'string', description: 'ARIA role of the field as shown in ariaTree. Usually: textbox, searchbox, spinbutton' },
              name: { type: 'string', description: 'Accessible name of the field as shown in ariaTree.' },
              value: { type: 'string', description: 'Value to type. Use %variable% tokens for credentials.' },
            },
            required: ['role', 'name', 'value'],
          },
        },
      },
      required: ['fields'],
    },
  },
  {
    name: 'scroll',
    description: 'Scroll the page up or down by a percentage of the viewport height.',
    parameters: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['up', 'down'] },
        percentage: { type: 'number', description: 'Percentage of viewport height to scroll. Default: 80' },
      },
      required: ['direction'],
    },
  },
  {
    name: 'goto',
    description: 'Navigate to a URL.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The URL to navigate to' },
      },
      required: ['url'],
    },
  },
  {
    name: 'keys',
    description:
      'Send keyboard input. Use method="press" for keys like Enter, Tab, Escape, arrows, shortcuts (Ctrl+A). ' +
      'Use method="type" to type text into the currently focused element.',
    parameters: {
      type: 'object',
      properties: {
        method: { type: 'string', enum: ['press', 'type'] },
        value: { type: 'string', description: 'Key or combo to press (e.g. "Enter", "Tab", "Ctrl+A") or text to type' },
      },
      required: ['method', 'value'],
    },
  },
  {
    name: 'wait',
    description: 'Wait for a number of milliseconds. Use to let the page settle after animations or loading.',
    parameters: {
      type: 'object',
      properties: {
        timeMs: { type: 'number', description: 'Milliseconds to wait (100–10000)' },
      },
      required: ['timeMs'],
    },
  },
  {
    name: 'done',
    description: 'Signal that the task is complete. Call this when all steps have been performed.',
    parameters: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'Brief summary of what was accomplished' },
      },
      required: ['summary'],
    },
  },
];

// ── Tool executor ─────────────────────────────────────────────────────────────

type ToolResult = { success: boolean; [key: string]: unknown };

function substituteVariables(text: string, variables: Record<string, string>): string {
  let result = text;
  for (const [key, value] of Object.entries(variables)) {
    result = result.split(`%${key}%`).join(value);
  }
  return result;
}

/**
 * Resolve an element by role + name with a fallback chain:
 * 1. getByRole(role, { name }) — works when element has an accessible name
 * 2. locator([role="..."]).filter({ hasText: name }) — works when name is inner/placeholder text
 * 3. locator([role="..."]).first() — last resort when only one such element exists
 */
async function resolveByRoleWithFallback(
  page: Page,
  role: string,
  name: string,
) {
  const ariaRole = role as Parameters<Page['getByRole']>[0];

  // Strategy 0: if a dialog is open, scope the search inside it first.
  // This prevents clicking a same-named element on the page behind the dialog.
  // [role="dialog"] and [role="alertdialog"] are standard W3C ARIA roles.
  const dialog = page.locator('[role="dialog"],[role="alertdialog"]').last();
  if ((await dialog.count()) > 0) {
    const inDialog = dialog.getByRole(ariaRole, { name });
    if ((await inDialog.count()) > 0) {
      console.log(`[locator] resolved inside dialog via getByRole(${role}, name="${name}")`);
      return inDialog.first();
    }
  }

  // Strategy 1: accessible name match
  const byRole = page.getByRole(ariaRole, { name });
  if ((await byRole.count()) > 0) {
    console.log(`[locator] resolved via getByRole(${role}, name="${name}")`);
    return byRole.first();
  }

  // Strategy 2: inner text / placeholder match
  const byText = page.locator(`[role="${role}"]`, { hasText: name });
  if ((await byText.count()) > 0) {
    console.log(`[locator] resolved via hasText fallback for role=${role} name="${name}"`);
    return byText.first();
  }

  // Strategy 3: only one element of this role on the page
  const all = page.locator(`[role="${role}"]`);
  const count = await all.count();
  if (count === 1) {
    console.log(`[locator] resolved via sole-element fallback for role=${role} (name="${name}" not matched)`);
    return all.first();
  }

  // Strategy 4: visible text match — handles custom components that render without a role attribute
  // (e.g. Ant Design Select renders a <div> with visible placeholder text but no role="combobox")
  const byVisibleText = page.getByText(name, { exact: false });
  if ((await byVisibleText.count()) > 0) {
    console.log(`[locator] resolved via getByText fallback for role=${role} name="${name}"`);
    return byVisibleText.first();
  }

  // Give up — return the standard locator and let it fail with a useful error
  console.log(`[locator] no fallback matched for role=${role} name="${name}" (${count} elements found)`);
  return page.getByRole(ariaRole, { name });
}

/**
 * Click a dropdown option that is already visible in the viewport.
 *
 * Custom dropdown libraries often render their option list in a portal (appended to body)
 * and use CSS positioning. Playwright's standard click fails with "element is not visible"
 * because its visibility check follows the DOM tree rather than the painted position.
 *
 * Clicking via bounding-box coordinates sidesteps this — it sends a real mouse event to
 * the screen position of the element, exactly like a user would click it.
 */
async function clickDropdownOption(page: Page, option: string): Promise<void> {
  // Brief wait for dropdown open animation to settle so elements get real coordinates
  await page.waitForTimeout(300);

  // Find the option — try role-based selectors first, then fall back to text matching
  const candidates = [
    page.getByRole('option', { name: option }),
    page.getByRole('menuitem', { name: option }),
    page.getByRole('listitem', { name: option }),
    page.getByText(option, { exact: true }),
    page.getByText(option, { exact: false }),
  ];

  // Poll up to 2s for options to appear (dropdown animation may delay rendering)
  const deadline = Date.now() + 2000;
  let optionLoc = null;
  while (Date.now() < deadline) {
    for (const loc of candidates) {
      if ((await loc.count()) > 0) { optionLoc = loc.first(); break; }
    }
    if (optionLoc) break;
    await page.waitForTimeout(150);
  }

  if (!optionLoc) {
    throw new Error(`Option "${option}" not found in dropdown`);
  }

  const box = await optionLoc.boundingBox().catch(() => null);
  if (box) {
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    console.log(`[locator] clicking option via coordinates (${Math.round(x)}, ${Math.round(y)})`);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    await cdp.detach();
    return;
  }

  throw new Error(`Option "${option}" found but has no bounding box (not visible)`);
}

/** Google/Gemini returns coordinates normalized to 0–1000 range. Convert to actual viewport pixels. */
function normalizeCoordinates(
  x: number,
  y: number,
  llmProvider: string | undefined,
  viewport: { width: number; height: number },
): { x: number; y: number } {
  if (llmProvider === 'google') {
    return {
      x: Math.floor((Math.min(999, Math.max(0, x)) / 1000) * viewport.width),
      y: Math.floor((Math.min(999, Math.max(0, y)) / 1000) * viewport.height),
    };
  }
  return { x, y };
}

export async function executeTool(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolResult> {
  const { page, variables } = ctx;

  if (name === 'click') {
    const x = args['x'] as number | undefined;
    const y = args['y'] as number | undefined;
    const role = args['role'] as string | undefined;
    const elemName = args['name'] as string | undefined;

    try {
      if (role && elemName) {
        // ARIA mode takes priority when role+name are provided — more reliable than
        // coordinate estimation from screenshots (especially for non-GPT-4o models).
        // ARIA mode — resolve element, get its bounding box, then click via CDP at its center.
        // This is the same approach as Stagehand's act(): the LLM identifies the element by
        // role/name (what GPT-4o is reliable at), and we compute the coordinates from the DOM
        // rather than asking the LLM to estimate pixels from a screenshot.
        console.log(`[tool:click] ARIA click role="${role}" name="${elemName}"`);
        const locator = await resolveByRoleWithFallback(page, role, elemName);
        await locator.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
        const box = await locator.boundingBox();
        if (box) {
          const cx = box.x + box.width / 2;
          const cy = box.y + box.height / 2;
          console.log(`[tool:click] resolved bounding box → CDP click at (${Math.round(cx)}, ${Math.round(cy)})`);
          const cdp = await page.context().newCDPSession(page);
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: cy, button: 'none' });
          await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', clickCount: 1 });
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', clickCount: 1 });
          await cdp.detach();
        } else {
          // Element found but not in viewport — fall back to Playwright click
          console.log(`[tool:click] no bounding box, falling back to locator.click()`);
          await locator.click({ timeout: 10000 });
        }
      } else if (x !== undefined && y !== undefined) {
        // Coordinate-only mode (no role+name provided)
        const vp = page.viewportSize() ?? { width: 1280, height: 800 };
        const { x: nx, y: ny } = normalizeCoordinates(x, y, ctx.llmProvider, vp);
        console.log(`[tool:click] coordinate click (${Math.round(nx)}, ${Math.round(ny)})${ctx.llmProvider === 'google' ? ` [normalized from (${Math.round(x)}, ${Math.round(y)})]` : ''}`);
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: nx, y: ny, button: 'none' });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: nx, y: ny, button: 'left', clickCount: 1 });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: nx, y: ny, button: 'left', clickCount: 1 });
        await cdp.detach();
        const tag = await page.evaluate(
          ({ cx, cy }: { cx: number; cy: number }) => {
            const el = document.elementFromPoint(cx, cy) as HTMLElement | null;
            return el ? `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${el.className ? '.' + String(el.className).split(' ')[0] : ''}` : null;
          },
          { cx: x, cy: y },
        );
        console.log(`[tool:click] clicked element: ${tag ?? 'nothing at coordinates'}`);
      } else {
        return { success: false, error: 'Provide either x+y coordinates or role+name' };
      }

      await waitForDomStable(page, 400, 6000);
      console.log('[tool:click] clicked');
      return { success: true, x, y, role, name: elemName };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error(`[tool:click] error: ${msg}`);
      return { success: false, error: msg };
    }
  }

  if (name === 'fill') {
    const role = args['role'] as string;
    const elemName = args['name'] as string;
    const rawValue = args['value'] as string;
    const value = substituteVariables(rawValue, variables);
    console.log(`[tool:fill] role="${role}" name="${elemName}" value="${value}"`);
    try {
      const locator = await resolveByRoleWithFallback(page, role, elemName);
      await locator.fill(value, { timeout: 10000 });
      await waitForDomStable(page, 200, 3000); // fill rarely triggers heavy DOM changes
      console.log('[tool:fill] filled');
      return { success: true, role, name: elemName };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error(`[tool:fill] error: ${msg}`);
      return { success: false, error: msg };
    }
  }

  if (name === 'select') {
    const role = args['role'] as string;
    const elemName = args['name'] as string;
    const option = args['option'] as string;
    console.log(`[tool:select] role="${role}" name="${elemName}" option="${option}"`);
    try {
      const locator = await resolveByRoleWithFallback(page, role, elemName);
      // Try native selectOption first (works for <select>)
      try {
        await locator.selectOption({ label: option }, { timeout: 3000 });
      } catch {
        console.log('[tool:select] native select failed, trying custom dropdown...');

        // Only click the trigger if the dropdown is not already open.
        // Clicking an open trigger toggles it closed, making options invisible.
        const isOpen = (await page.getByRole('option').count()) > 0
          || (await page.getByRole('listitem').count()) > 0;

        if (!isOpen) {
          console.log('[tool:select] opening dropdown...');
          await locator.click({ timeout: 5000 });
        } else {
          console.log('[tool:select] dropdown already open, skipping trigger click');
        }

        await clickDropdownOption(page, option);
      }
      await waitForDomStable(page, 400, 5000); // selection can trigger re-renders
      console.log('[tool:select] selected');
      return { success: true, role, name: elemName, option };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error(`[tool:select] error: ${msg}`);
      return { success: false, error: msg };
    }
  }

  if (name === 'fillForm') {
    const fields = args['fields'] as Array<{ role: string; name: string; value: string }>;
    console.log(`[tool:fillForm] filling ${fields.length} field(s)...`);
    const results = [];

    for (const field of fields) {
      const resolvedValue = substituteVariables(field.value, variables);
      console.log(`[tool:fillForm] role="${field.role}" name="${field.name}" value="${resolvedValue}"`);
      try {
        const locator = await resolveByRoleWithFallback(page, field.role, field.name);

        await locator.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {
          console.log('[tool:fillForm] scroll failed, continuing...');
        });

        await locator.fill(resolvedValue, { timeout: 10000 });
        results.push({ name: field.name, success: true });
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        console.error(`[tool:fillForm] field error (${field.name}): ${msg}`);
        results.push({ name: field.name, success: false, error: msg });
      }
    }

    await waitForDomStable(page, 300, 4000);
    const allOk = results.every((r) => r.success);
    console.log(`[tool:fillForm] done — ${allOk ? 'all fields filled' : 'some fields failed'}`);
    return { success: allOk, fields: results };
  }

  if (name === 'scroll') {
    const direction = args['direction'] as string;
    const percentage = (args['percentage'] as number | undefined) ?? 80;
    console.log(`[tool:scroll] ${direction} ${percentage}%`);
    try {
      const viewportSize = page.viewportSize() ?? { width: 1280, height: 800 };
      const scrollDistance = Math.round((viewportSize.height * percentage) / 100);
      const deltaY = direction === 'up' ? -scrollDistance : scrollDistance;
      await page.mouse.wheel(0, deltaY);
      await page.waitForTimeout(300);
      console.log(`[tool:scroll] scrolled ${scrollDistance}px ${direction}`);
      return { success: true, direction, scrolledPx: scrollDistance };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error(`[tool:scroll] error: ${msg}`);
      return { success: false, error: msg };
    }
  }

  if (name === 'goto') {
    const url = args['url'] as string;
    console.log(`[tool:goto] navigating to ${url}...`);
    try {
      // Wait for 'load' (all resources) then networkidle for SPA hydration
      // 'load' ensures all JS bundles are downloaded before we wait for DOM stability
      await page.goto(url, { waitUntil: 'load', timeout: 30000 });
      await waitForDomStable(page, 500, 8000); // longer budget — full page navigation
      const finalUrl = page.url();
      console.log(`[tool:goto] loaded — url: ${finalUrl}`);
      return { success: true, url: finalUrl };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error(`[tool:goto] error: ${msg}`);
      return { success: false, error: msg };
    }
  }

  if (name === 'keys') {
    const method = args['method'] as string;
    const value = args['value'] as string;
    console.log(`[tool:keys] ${method}: ${value}`);
    try {
      if (method === 'press') {
        await page.keyboard.press(value);
      } else {
        await page.keyboard.type(value, { delay: 50 });
      }
      await waitForDomStable(page, 400, 6000); // Enter/Tab can submit forms or trigger nav
      console.log('[tool:keys] done');
      return { success: true, method, value };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error(`[tool:keys] error: ${msg}`);
      return { success: false, error: msg };
    }
  }

  if (name === 'wait') {
    const timeMs = args['timeMs'] as number;
    console.log(`[tool:wait] waiting ${timeMs}ms...`);
    await page.waitForTimeout(timeMs);
    console.log('[tool:wait] done');
    return { success: true, waited: timeMs };
  }

  if (name === 'done') {
    const summary = args['summary'] as string;
    console.log(`[tool:done] task complete — ${summary}`);
    return { success: true, taskComplete: true, summary };
  }

  return { success: false, error: `Unknown tool: ${name}` };
}
