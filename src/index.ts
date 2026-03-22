import "dotenv/config";
import fs from "fs";
import path from "path";
import { v4 as uuidv4 } from "uuid";
import express, { Request, Response } from "express";
import { marked } from "marked";
import { launchBrowser, closeBrowser } from "./browser/launcher";
import { handleLogin } from "./login/loginHandler";
import { runAgentLoop } from "./agent/agentLoop";
import { compileMdx, compileMdxFromSlug } from "./mdx/mdxCompiler";
import { resolveConfig } from "./config";

const app = express();
const PORT = process.env.PORT ?? 3000;

app.use(express.json());

// Serve screenshot files so tutorial HTML can display them
app.use("/storage", express.static(path.join("src", "storage")));

// ── Agent config — edit here before running ───────────────────────────────────

const AGENT_CONFIG = resolveConfig({
  model: "gemini-3-flash-preview",
  headless: false,
  maxSteps: 30,
  imageQuality: "high",
  mdxModel: "gemini-3-flash-preview",
});

// ── POST /api/generate ────────────────────────────────────────────────────────

app.post("/api/generate", async (req: Request, res: Response) => {
  const { url, prompt, credentials } = req.body as {
    url?: string;
    prompt?: string;
    credentials?: Record<string, string>;
  };

  if (!url || !prompt) {
    res.status(400).json({ error: "url and prompt are required" });
    return;
  }

  const slug = uuidv4().split("-")[0]!;
  console.log(`\n[api] POST /api/generate — slug: ${slug}`);
  console.log(`[api] url: ${url}`);
  console.log(`[api] prompt: ${prompt}`);
  console.log(
    `[api] model: ${AGENT_CONFIG.model} | provider: ${AGENT_CONFIG.llmProvider} | headless: ${AGENT_CONFIG.headless} | maxSteps: ${AGENT_CONFIG.maxSteps} | imageQuality: ${AGENT_CONFIG.imageQuality}`,
  );

  // Respond immediately
  res.json({
    slug,
    status: "in progress",
    tutorialUrl: `http://localhost:${PORT}/api/tutorials/${slug}`,
  });

  // Run the full pipeline in the background
  runPipeline(slug, url, prompt, credentials ?? {}, AGENT_CONFIG).catch(
    (err: unknown) => {
      console.error(`[pipeline] error for slug ${slug}:`, err);
    },
  );
});

// ── GET /api/tutorials/:slug ──────────────────────────────────────────────────

app.get("/api/tutorials/:slug", async (req: Request, res: Response) => {
  const slug = req.params["slug"] as string;
  console.log(`[api] GET /api/tutorials/${slug}`);

  const mdxPath = path.join("src", "storage", slug, "tutorial.mdx");

  if (!slug || !fs.existsSync(mdxPath)) {
    res
      .status(404)
      .json({ error: "Tutorial not found. It may still be generating." });
    return;
  }

  const mdxContent = fs.readFileSync(mdxPath, "utf8");
  const htmlBody = await marked(mdxContent);

  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Tutorial — ${slug}</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 800px; margin: 40px auto; padding: 0 20px; line-height: 1.6; color: #222; }
    h1 { font-size: 2rem; margin-bottom: 0.5rem; }
    h2 { font-size: 1.3rem; margin-top: 2rem; }
    img { max-width: 100%; border: 1px solid #ddd; border-radius: 6px; margin: 12px 0; }
    code { background: #f4f4f4; padding: 2px 6px; border-radius: 4px; }
    pre { background: #f4f4f4; padding: 16px; border-radius: 6px; overflow-x: auto; }
  </style>
</head>
<body>
${htmlBody}
</body>
</html>`);
});

// ── GET /api/tutorials/:slug/recompile ────────────────────────────────────────

app.get(
  "/api/tutorials/:slug/recompile",
  async (req: Request, res: Response) => {
    const slug = req.params["slug"] as string;
    console.log(`[api] GET /api/tutorials/${slug}/recompile`);

    if (!slug) {
      res.status(400).json({ error: "slug required" });
      return;
    }

    try {
      await compileMdxFromSlug(slug, AGENT_CONFIG);
      res.json({
        status: "recompiled",
        tutorialUrl: `http://localhost:${PORT}/api/tutorials/${slug}`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: msg });
    }
  },
);

// ── Pipeline ──────────────────────────────────────────────────────────────────

async function runPipeline(
  slug: string,
  url: string,
  prompt: string,
  credentials: Record<string, string>,
  config: import("./config").ResolvedConfig,
): Promise<void> {
  const { browser, page } = await launchBrowser(config.headless);

  try {
    // Step 1: Login (if credentials provided)
    if (Object.keys(credentials).length > 0) {
      await handleLogin(page, url, credentials, config);
    } else {
      console.log("[pipeline] no credentials — skipping login");
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
    }

    // Step 2: Run agent loop
    const session = await runAgentLoop(
      page,
      slug,
      url,
      prompt,
      credentials,
      config,
    );

    // Step 3: Compile MDX
    try {
      await compileMdx(session, config);
    } catch (mdxErr) {
      console.error(`[pipeline] MDX compile failed for slug ${slug}:`, mdxErr);
      throw mdxErr;
    }

    const tutorialUrl = `http://localhost:${PORT}/api/tutorials/${slug}`;
    console.log(`\nDONE ✓ ${tutorialUrl}`);
  } finally {
    await closeBrowser({ browser, context: page.context(), page });
  }
}

// ── Start server ──────────────────────────────────────────────────────────────

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
