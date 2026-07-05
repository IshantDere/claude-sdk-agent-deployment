import "dotenv/config";

import { query, type Options, type PermissionMode, type SettingSource } from "@anthropic-ai/claude-agent-sdk";
import express from "express";
import pg from "pg";
import { z } from "zod";

const { Pool } = pg;

const port = Number(process.env.PORT ?? 3000);
const defaultModel = z.string().min(1).parse(process.env.LITELLM_MODEL);
const hostWorkspace = process.env.AGENT_HOST_WORKSPACE;
const containerWorkspace = process.env.AGENT_CONTAINER_WORKSPACE ?? "/workspace";
const defaultCwd = resolveWorkspacePath(process.env.AGENT_WORKDIR ?? process.cwd());
const permissionModeSchema = z.enum(["default", "acceptEdits", "bypassPermissions", "plan", "delegate", "dontAsk"]);
const defaultPermissionMode = permissionModeSchema.parse(process.env.AGENT_PERMISSION_MODE ?? "acceptEdits");
const defaultMaxTurns = z.coerce.number().int().positive().parse(process.env.AGENT_MAX_TURNS ?? 10);
const staleRunSeconds = z.coerce.number().int().positive().parse(process.env.AGENT_STALE_RUN_SECONDS ?? 900);
const defaultTools = (process.env.AGENT_TOOLS ?? process.env.AGENT_ALLOWED_TOOLS ?? "Read,Write,Edit,Bash,Glob,Grep")
  .split(",")
  .map((tool) => tool.trim())
  .filter(Boolean);
const defaultAllowedTools = (process.env.AGENT_ALLOWED_TOOLS ?? "Read,Write,Edit,Bash,Glob,Grep")
  .split(",")
  .map((tool) => tool.trim())
  .filter(Boolean);
const defaultSkills = parseSkills(process.env.AGENT_SKILLS ?? "all");
const defaultSettingSources = parseSettingSources(process.env.AGENT_SETTING_SOURCES ?? "user,project");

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
  wait: z.boolean().optional(),
});

type AgentEvent = {
  type: string;
  payload: unknown;
};

type ToolUse = {
  name: string;
  input?: unknown;
};

type AgentRunRow = {
  id: string;
  prompt: string;
  model: string;
  status: string;
  result: string | null;
  error: string | null;
  tools: string[] | null;
  allowed_tools: string[] | null;
  tool_uses: ToolUse[] | null;
  created_at: string;
  finished_at: string | null;
};

type RunInput = z.infer<typeof runRequestSchema>;

type AgentRunSettings = {
  model: string;
  tools: string[];
  allowedTools: string[];
  permissionMode: PermissionMode;
  maxTurns: number;
  cwd: string;
};

type AgentOptionsWithSkills = Options & {
  skills?: "all" | string[];
};

function resolveWorkspacePath(path: string) {
  if (!hostWorkspace || !path.startsWith(hostWorkspace)) {
    return path;
  }

  const relativePath = path.slice(hostWorkspace.length).replace(/^\/+/, "");
  return relativePath ? `${containerWorkspace}/${relativePath}` : containerWorkspace;
}

function parseSkills(value: string): "all" | string[] {
  const trimmedValue = value.trim();
  if (trimmedValue === "all") {
    return "all";
  }

  return trimmedValue
    .split(",")
    .map((skill) => skill.trim())
    .filter(Boolean);
}

function parseSettingSources(value: string): SettingSource[] {
  const allowedSources = new Set<SettingSource>(["user", "project", "local"]);

  return value
    .split(",")
    .map((source) => source.trim())
    .filter(Boolean)
    .map((source) => {
      if (!allowedSources.has(source as SettingSource)) {
        throw new Error(`Invalid AGENT_SETTING_SOURCES value: ${source}`);
      }

      return source as SettingSource;
    });
}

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

  await pool.query("ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS tools JSONB NOT NULL DEFAULT '[]'::jsonb");
  await pool.query("ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS allowed_tools JSONB NOT NULL DEFAULT '[]'::jsonb");
  await pool.query("ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS tool_uses JSONB NOT NULL DEFAULT '[]'::jsonb");
}

async function markStaleRuns() {
  await pool.query(
    `
      UPDATE agent_runs
      SET status = $1, error = $2, finished_at = now()
      WHERE status = $3
        AND created_at < now() - ($4::text || ' seconds')::interval
    `,
    ["failed", `Agent run did not finish within ${staleRunSeconds} seconds`, "running", staleRunSeconds],
  );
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

function resolveRunSettings(input: RunInput): AgentRunSettings {
  return {
    model: defaultModel,
    tools: input.tools ?? defaultTools,
    allowedTools: input.allowedTools ?? defaultAllowedTools,
    permissionMode: input.permissionMode ?? defaultPermissionMode,
    maxTurns: input.maxTurns ?? defaultMaxTurns,
    cwd: input.cwd ? resolveWorkspacePath(input.cwd) : defaultCwd,
  };
}

async function createAgentRun(input: RunInput, settings: AgentRunSettings) {
  await markStaleRuns();

  const run = await pool.query<{ id: string }>(
    "INSERT INTO agent_runs (prompt, model, status, tools, allowed_tools, tool_uses) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
    [
      input.prompt,
      settings.model,
      "running",
      JSON.stringify(settings.tools),
      JSON.stringify(settings.allowedTools),
      JSON.stringify([]),
    ],
  );

  return run.rows[0].id;
}

async function executeAgentRun(runId: string, input: RunInput, settings: AgentRunSettings) {
  const { model, tools, allowedTools, permissionMode, maxTurns, cwd } = settings;
  const events: AgentEvent[] = [];
  const toolUses: ToolUse[] = [];
  let result = "";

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
    console.log(`Available tools for run ${runId}: ${tools.join(", ") || "(none)"}`);
    console.log(`Auto-approved tools for run ${runId}: ${allowedTools.join(", ") || "(none)"}`);

    const options: AgentOptionsWithSkills = {
      env: {
        ...process.env,
        ANTHROPIC_MODEL: model,
        ANTHROPIC_DEFAULT_SONNET_MODEL: model,
        ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
        ANTHROPIC_DEFAULT_OPUS_MODEL: model,
        ANTHROPIC_SMALL_FAST_MODEL: model,
      },
      tools,
      skills: defaultSkills,
      settingSources: defaultSettingSources,
      allowedTools,
      permissionMode,
      maxTurns,
      cwd,
      model,
    };

    for await (const message of query({
      prompt: input.prompt,
      options,
    })) {
      const messageToolUses = extractToolUses(message);
      for (const toolUse of messageToolUses) {
        console.log(`Tool call for run ${runId}: ${toolUse.name}`, toolUse.input ?? "");
        toolUses.push(toolUse);

        await pool.query("UPDATE agent_runs SET tool_uses = $1 WHERE id = $2", [
          JSON.stringify(toolUses),
          runId,
        ]);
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
      "UPDATE agent_runs SET status = $1, result = $2, events = $3, tool_uses = $4, finished_at = now() WHERE id = $5",
      ["completed", result, JSON.stringify(events), JSON.stringify(toolUses), runId],
    );

    return { id: runId, status: "completed", result, tools, allowedTools, toolUses, events };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    await pool.query(
      "UPDATE agent_runs SET status = $1, events = $2, tool_uses = $3, error = $4, finished_at = now() WHERE id = $5",
      ["failed", JSON.stringify(events), JSON.stringify(toolUses), message, runId],
    );

    throw error;
  }
}

async function runAgent(input: RunInput) {
  const settings = resolveRunSettings(input);
  const runId = await createAgentRun(input, settings);

  return executeAgentRun(runId, input, settings);
}

async function startAgent(input: RunInput) {
  const settings = resolveRunSettings(input);
  const runId = await createAgentRun(input, settings);

  void executeAgentRun(runId, input, settings).catch((error) => {
    console.error(`Background agent run ${runId} failed`, error);
  });

  return {
    id: runId,
    status: "running",
    tools: settings.tools,
    allowedTools: settings.allowedTools,
  };
}

async function main() {
  await initializeDatabase();
  await markStaleRuns();

  const app = express();
  app.use(express.json({ limit: "1mb" }));

  app.get("/health", async (_request, response) => {
    await pool.query("SELECT 1");
    response.json({ ok: true });
  });

  app.post("/agent/run", async (request, response, next) => {
    try {
      const input = runRequestSchema.parse(request.body);
      if (input.wait === false) {
        response.status(202).json(await startAgent(input));
        return;
      }

      response.json(await runAgent(input));
    } catch (error) {
      next(error);
    }
  });

  app.get("/agent/tools", async (_request, response) => {
    response.json({
      tools: defaultTools,
      allowedTools: defaultAllowedTools,
      skills: defaultSkills,
      settingSources: defaultSettingSources,
      permissionMode: defaultPermissionMode,
      maxTurns: defaultMaxTurns,
      cwd: defaultCwd,
    });
  });

  app.get("/agent/runs", async (_request, response) => {
    const runs = await pool.query<AgentRunRow>(`
      SELECT id, prompt, model, status, result, error, tools, allowed_tools, tool_uses, created_at, finished_at
      FROM agent_runs
      ORDER BY created_at DESC
      LIMIT 50
    `);

    response.json({
      runs: runs.rows.map((run) => ({
        id: run.id,
        prompt: run.prompt,
        model: run.model,
        status: run.status,
        result: run.result,
        error: run.error,
        tools: run.tools ?? [],
        allowedTools: run.allowed_tools ?? [],
        toolUses: run.tool_uses ?? [],
        created_at: run.created_at,
        finished_at: run.finished_at,
      })),
    });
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
      skills: defaultSkills,
      settingSources: defaultSettingSources,
    });
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
