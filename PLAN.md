# Tutorial Maker — Plan

## Goal
An API that accepts a URL, a prompt, and login credentials, then autonomously browses the target app, captures screenshots, and generates a step-by-step MDX tutorial.

---

## Input / Output

**Input**
```json
{
  "url": "https://app.engaze.ai",
  "prompt": "Create a tutorial on how to create a store",
  "credentials": { "email": "user@example.com", "password": "secret" }
}
```

**Output**
- `src/storage/{slug}/tutorial.mdx` — MDX tutorial with intro, numbered steps, conclusion
- `src/storage/{slug}/images/step-XX.png` — screenshots per step
- `src/storage/{slug}/raw-session.json` — full session log (reusable for recompilation)

---

## API

| Method | Route | Description |
|--------|-------|-------------|
| POST | `/api/generate` | Start generation, responds immediately with slug + "in progress" |
| GET | `/api/tutorials/:slug` | Serve rendered tutorial as HTML |

---

## Architecture

```
POST /api/generate
  └─ TutorialAgent (runs in background)
       ├─ 1. LoginHandler     — fills credentials, not part of tutorial
       ├─ 2. AgentLoop        — max 30 steps (configurable), breaks on done
       │     ├─ LLM calls tool (1 call per iteration)
       │     ├─ Browser executes tool
       │     ├─ Auto: scroll → screenshot → record step
       │     └─ Break on done() or maxSteps
       ├─ 3. SessionRecorder  — saves raw-session.json
       └─ 4. MDXCompiler      — LLM writes tutorial.mdx from session
            └─ Console: DONE ✓ http://localhost:3000/api/tutorials/{slug}
```

---

## Agent Tools

| Tool | Purpose |
|------|---------|
| `ariaTree` | Read full page accessibility tree (all elements, even off-screen) |
| `screenshot` | Capture current viewport |
| `act` | Single action — click, type, by a11y element ID |
| `fillForm` | Fill all form fields in one LLM call, browser scrolls + screenshots each field |
| `scroll` | Scroll the page |
| `goto` | Navigate to URL |
| `keys` | Keyboard input (Enter, Tab, Escape) |
| `wait` | Wait for page settle |
| `done` | Signal task complete — breaks loop immediately |

---

## LLM Strategy

| Task | Model | Why |
|------|-------|-----|
| Agent loop (per step) | `gpt-4o` | Needs vision + reasoning |
| MDX compilation (end) | `gpt-4o-mini` | Writing from structured data, cheaper |

- Credentials passed as `%email%`, `%password%` variables — never raw in LLM context
- LLM invents form values when not specified in prompt
- `fillForm`: 1 LLM call fills all fields; browser scrolls to each field and screenshots before+after

---

## Screenshot Strategy

- Captured automatically after every state-changing tool execution
- `fillForm` scrolls to each field and captures before + after fill
- All screenshots saved to disk
- MDX compiler selects the most relevant ones for the final tutorial

---

## Key Patterns (from Stagehand)

- A11y tree extraction via Playwright `ariaSnapshot()`
- Variable substitution for credentials (`%key%` tokens)
- Two-step dropdown handling (click open → click option)
- XML-tagged system prompt structure

---

## Stack

- **Browser**: Playwright (headed for development)
- **LLM**: OpenAI SDK (native tool calling — no Vercel AI SDK)
- **Server**: Express 5
- **Schema validation**: Zod
- **Language**: TypeScript
