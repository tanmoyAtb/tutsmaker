# Project: AI Tutorial Maker

Automated browser agent that visits a web app, performs a task, and generates a step-by-step MDX tutorial with screenshots.

## Architecture

```
POST /api/generate (url, prompt, credentials)
  → loginHandler     — LLM-driven login if credentials provided
  → agentLoop        — LLM-driven browser automation (screenshot + ARIA → tool calls)
  → compileMdx       — LLM converts raw session to MDX tutorial
  → GET /api/tutorials/:slug
```

## Key files

- `src/index.ts` — Express server + `AGENT_CONFIG` (edit here to change model/settings)
- `src/agent/agentLoop.ts` — main agent loop, session recording
- `src/login/loginHandler.ts` — login-specific agent loop
- `src/tools/index.ts` — browser tools (click, fill, select, scroll, keys, goto, wait, done)
- `src/browser/` — Playwright utilities (launcher, screenshot, a11y, domStable)
- `src/llm/` — provider abstraction (OpenAI, Gemini, Anthropic)
- `src/mdx/mdxCompiler.ts` — converts raw session JSON to MDX tutorial
- `src/config.ts` — `BrowserAgentConfig` / `ResolvedConfig`

## LLM provider system

Internal `Message[]` types — no provider SDK types leak into agent code.
`createProvider(providerName, { model })` returns an `LLMProvider`.
`inferProvider(model)` auto-detects provider from model name prefix.

Supported providers: `openai`, `google`, `anthropic`

## Config (src/index.ts)

```ts
const AGENT_CONFIG = resolveConfig({
  model: "gemini-3-flash-preview",   // agent model
  mdxModel: "gemini-3-flash-preview", // tutorial compilation model
  headless: false,
  maxSteps: 30,
  imageQuality: "high",
  keepLastScreenshots: 2,
});
```

## Important behaviours

- **Gemini coordinates**: Gemini returns coordinates in 0–1000 range. `normalizeCoordinates()` in tools/index.ts converts to viewport pixels.
- **Gemini thought_signature**: Thinking models attach `thought_signature` to function call parts. Preserved via `_rawProviderContent` on `AssistantMessage` and replayed verbatim in history.
- **Click priority**: ARIA mode (role+name) takes priority over coordinates when both are provided — more reliable across models.
- **Image pruning**: Only last `keepLastScreenshots` screenshots sent to LLM per call. Older ones replaced with placeholder text.
- **Consecutive messages**: Gemini requires strict user/model alternation. `toGeminiContents()` merges consecutive same-role turns.
- **Tool calling**: `mode: ANY` (Gemini) / `tool_choice: required` (OpenAI) only when tools array is non-empty. Empty tools array = plain text generation (used by MDX compiler).

## Storage layout

```
src/storage/
  <slug>/
    raw-session.json   — full agent session with steps, config, usage
    tutorial.mdx       — generated tutorial
    images/
      step-00.png
      step-01.png
      ...
  _login/
    images/            — login-phase screenshots (not saved in session)
```

## Running

```bash
npm run dev          # start dev server on :3000
```

```bash
# Generate a tutorial
curl -X POST http://localhost:3000/api/generate \
  -H "Content-Type: application/json" \
  -d '{"url":"https://example.com","prompt":"Create a store","credentials":{"email":"...","password":"..."}}'

# View tutorial
open http://localhost:3000/api/tutorials/<slug>

# Recompile MDX without re-running agent
curl http://localhost:3000/api/tutorials/<slug>/recompile
```

## Planned: Knowledge system (MongoDB)

Post-run knowledge extraction into three MongoDB collections:
- `domain_concepts` — app ontology (Store, Product, Variant, etc.)
- `domain_procedures` — how to do things, with full attempt/failure history
- `ui_behaviors` — component-level quirks (custom dropdowns, confirmation dialogs, etc.)

Pre-run context injection: relevant knowledge injected into agent system prompt so the agent starts knowing the app rather than re-discovering it every run.
