# Implementation Stages

## Stage 1 — Project Setup
Install dependencies, configure TypeScript, set up `.env`.
Uses native `openai` SDK only — no Vercel AI SDK.

**implementation: DONE**

---

## Stage 2 — Browser Infrastructure
Playwright launcher (headed), a11y tree extraction (from Stagehand), screenshot utility, DOM stability helper (`waitForDomStable` — MutationObserver-based, replaces `networkidle` for React SPAs).

**implementation: DONE**

---

## Stage 3 — Agent Tools
Action-only tools: `click`, `fill`, `select`, `fillForm`, `scroll`, `goto`, `keys`, `wait`, `done`.
`ariaTree` and `screenshot` are **not tools** — they are infrastructure captured automatically by the agent loop before every LLM decision (see Stage 5).
Uses native OpenAI tool definition format + `executeTool()` dispatcher.

**`click` tool — dual mode (LLM decides):**
- Coordinate mode (`x`, `y`): LLM reads pixel position from the screenshot and clicks there directly via `page.mouse.click()`. Preferred — works for any element including custom components and portal-rendered dropdowns.
- ARIA mode (`role`, `name`): fallback for elements present in the ARIA tree but not visible on screen. LLM should call `scroll()` first when possible, then use coordinates on the next step.

**`select` tool:** clicks the dropdown trigger to open it (skips if already open), then clicks the option via bounding-box coordinates — handles portal-rendered custom dropdowns.

**implementation: DONE**

---

## Stage 4 — Login Handler
Variable substitution (`%key%` tokens), login form detection, fill and submit, success detection.
Uses the same auto-observe loop as the agent: screenshot + ARIA tree injected before each LLM step.

**implementation: DONE**

---

## Stage 5 — Agent Loop
**Hybrid observe-then-act loop** (Stagehand-inspired):
- At the start of every iteration: `waitForDomStable` → capture screenshot + ARIA tree in parallel → inject as a vision message (`detail: low`) alongside the tree text and current URL.
- LLM always has fresh visual + structural context before deciding its next action.
- LLM calls action tools only (`click`, `fill`, etc.) — no observation tools needed.
- `tool_choice: "required"` — LLM must always call a tool.
- Observe screenshot is attached to the first session step of each round for the tutorial.
- Max 30 steps, breaks on `done`. Saves `raw-session.json`.

**implementation: DONE**

---

## Stage 6 — MDX Compiler
Reads `raw-session.json`, selects screenshots, calls `gpt-4o-mini`, writes `tutorial.mdx`.

**implementation: DONE**

---

## Stage 7 — Express API
`POST /api/generate` (async, returns slug immediately), `GET /api/tutorials/:slug` (renders MDX to HTML).
Screenshots served at `/storage/:slug/images/*` via `express.static`.

**implementation: DONE**
