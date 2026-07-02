import "dotenv/config";

import { query, type PermissionMode } from "@anthropic-ai/claude-agent-sdk";
import express from "express";
import pg from "pg";
import { z } from "zod";

const { Pool } = pg;

const port = Number(process.env.PORT ?? 3000);
const defaultModel = z.string().min(1).parse(process.env.LITELLM_MODEL);
const defaultCwd = process.env.AGENT_WORKDIR ?? process.cwd();
const permissionModeSchema = z.enum(["default", "acceptEdits", "bypassPermissions", "plan", "delegate", "dontAsk"]);
const defaultPermissionMode = permissionModeSchema.parse(process.env.AGENT_PERMISSION_MODE ?? "acceptEdits");
const defaultMaxTurns = z.coerce.number().int().positive().parse(process.env.AGENT_MAX_TURNS ?? 10);
const defaultTools = (process.env.AGENT_TOOLS ?? process.env.AGENT_ALLOWED_TOOLS ?? "Read,Write,Edit,Bash,Glob,Grep")
  .split(",")
  .map((tool) => tool.trim())
  .filter(Boolean);
const defaultAllowedTools = (process.env.AGENT_ALLOWED_TOOLS ?? "Read,Write,Edit,Bash,Glob,Grep")
  .split(",")
  .map((tool) => tool.trim())
  .filter(Boolean);

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

const runRequestSchema = z.object({
  prompt: z.string().min(1),
  cwd: z.string().min(1).optional(),
  permissionMode: permissionModeSchema.optional(),
  maxTurns: z.number().int().positive().optional(),
  tools: z.array(z.string().min(1)).optional(),
  allowedTools: z.array(z.string().min(1)).optional(),
});

type AgentEvent = {
  type: string;
  payload: unknown;
};

type ToolUse = {
  name: string;
  input?: unknown;
};

async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS agent_runs (
      id BIGSERIAL PRIMARY KEY,
      prompt TEXT NOT NULL,
      model TEXT NOT NULL,
      status TEXT NOT NULL,
      result TEXT,
      events JSONB NOT NULL DEFAULT '[]'::jsonb,
      error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      finished_at TIMESTAMPTZ
    )
  `);
}

function messageType(message: unknown) {
  if (message && typeof message === "object" && "type" in message) {
    return String((message as { type: unknown }).type);
  }

  return "message";
}

function extractToolUses(message: unknown): ToolUse[] {
  if (!message || typeof message !== "object" || !("type" in message) || message.type !== "assistant") {
    return [];
  }

  const content = (message as { message?: { content?: unknown } }).message?.content;
  if (!Array.isArray(content)) {
    return [];
  }

  return content.flatMap((block): ToolUse[] => {
    if (!block || typeof block !== "object" || !("name" in block) || typeof block.name !== "string") {
      return [];
    }

    return [{ name: block.name, input: "input" in block ? block.input : undefined }];
  });
}

async function runAgent(input: z.infer<typeof runRequestSchema>) {
  const model = defaultModel;
  const tools = input.tools ?? defaultTools;
  const allowedTools = input.allowedTools ?? defaultAllowedTools;
  const permissionMode: PermissionMode = input.permissionMode ?? defaultPermissionMode;
  const maxTurns = input.maxTurns ?? defaultMaxTurns;
  const cwd = input.cwd ?? defaultCwd;
  const events: AgentEvent[] = [];
  const toolUses: ToolUse[] = [];
  let result = "";

  const run = await pool.query<{ id: string }>(
    "INSERT INTO agent_runs (prompt, model, status) VALUES ($1, $2, $3) RETURNING id",
    [input.prompt, model, "running"],
  );
  const runId = run.rows[0].id;

  try {
    console.log("Starting agent run", {
      runId,
      model,
      cwd,
      permissionMode,
      maxTurns,
      tools,
      allowedTools,
    });

    for await (const message of query({
      prompt: input.prompt,
      options: {
        env: {
          ...process.env,
          ANTHROPIC_MODEL: model,
          ANTHROPIC_DEFAULT_SONNET_MODEL: model,
          ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
          ANTHROPIC_DEFAULT_OPUS_MODEL: model,
          ANTHROPIC_SMALL_FAST_MODEL: model,
        },
        tools,
        allowedTools,
        permissionMode,
        maxTurns,
        cwd,
        model,
      },
    })) {
      const messageToolUses = extractToolUses(message);
      for (const toolUse of messageToolUses) {
        console.log(`Tool: ${toolUse.name}`, toolUse.input ?? "");
        toolUses.push(toolUse);
      }

      events.push({
        type: messageType(message),
        payload: message,
      });

      if (message && typeof message === "object" && "result" in message) {
        result = String((message as { result: unknown }).result ?? "");
      }
    }

    await pool.query(
      "UPDATE agent_runs SET status = $1, result = $2, events = $3, finished_at = now() WHERE id = $4",
      ["completed", result, JSON.stringify(events), runId],
    );

    return { id: runId, status: "completed", result, toolUses, events };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    await pool.query(
      "UPDATE agent_runs SET status = $1, events = $2, error = $3, finished_at = now() WHERE id = $4",
      ["failed", JSON.stringify(events), message, runId],
    );

    throw error;
  }
}

async function main() {
  await initializeDatabase();

  const app = express();
  app.use(express.json({ limit: "1mb" }));

  app.get("/health", async (_request, response) => {
    await pool.query("SELECT 1");
    response.json({ ok: true });
  });

  app.post("/agent/run", async (request, response, next) => {
    try {
      const input = runRequestSchema.parse(request.body);
      response.json(await runAgent(input));
    } catch (error) {
      next(error);
    }
  });

  app.get("/agent/runs", async (_request, response) => {
    const runs = await pool.query(`
      SELECT id, prompt, model, status, result, error, created_at, finished_at
      FROM agent_runs
      ORDER BY created_at DESC
      LIMIT 50
    `);

    response.json({ runs: runs.rows });
  });

  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    const status = error instanceof z.ZodError ? 400 : 500;
    const message = error instanceof Error ? error.message : String(error);

    response.status(status).json({ error: message });
  });

  app.listen(port, () => {
    console.log(`Agent service listening on port ${port}`);
    console.log("Agent defaults", {
      model: defaultModel,
      cwd: defaultCwd,
      permissionMode: defaultPermissionMode,
      maxTurns: defaultMaxTurns,
      tools: defaultTools,
      allowedTools: defaultAllowedTools,
    });
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
