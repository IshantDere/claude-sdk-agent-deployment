# Claude Agent SDK + LiteLLM + Postgres

Dockerized TypeScript service for running the Anthropic Claude Agent SDK through a LiteLLM proxy, with Postgres storing agent run history.

## Setup

```bash
cp .env.example .env
```

Edit `.env` and set:

- `LITELLM_MODEL` for the real LiteLLM model, for example `anthropic/claude-sonnet-4-20250514`.
- `LITELLM_MASTER_KEY` for LiteLLM admin/API authorization.
- `LITELLM_VIRTUAL_KEY` to the LiteLLM virtual key the Agent SDK should use for model calls. Provider keys should stay in your LiteLLM backend/key configuration.
- `LITELLM_UI_USERNAME` and `LITELLM_UI_PASSWORD` for the LiteLLM UI login.

## Run

```bash
docker compose up --build
```

Or start the stack and ask the agent to create `hello.py`:

```bash
bash run.sh
```

`run.sh` reuses already-running compose services so repeated agent runs do not recreate the containers. To force a rebuild/recreate after changing Docker dependencies or service config, run:

```bash
AGENT_REBUILD=1 bash run.sh
```

By default, `run.sh` starts the agent run in the background and returns once the service accepts it. To block until the run completes, use:

```bash
AGENT_WAIT=1 bash run.sh
```

Blocking requests are capped by `AGENT_HTTP_TIMEOUT`, which defaults to `180` seconds.

For quick script runs, `run.sh` sends `maxTurns: 4` by default to avoid burning through model quota. Override it with:

```bash
AGENT_RUN_MAX_TURNS=10 bash run.sh
```

`run.sh` caps printed response output with `AGENT_RUN_OUTPUT_MAX_CHARS`, defaulting to `20000` characters. Set it to `0` to print the full response:

```bash
AGENT_RUN_OUTPUT_MAX_CHARS=0 bash run.sh
```

## Use

```bash
curl -s http://localhost:3000/health
```

```bash
curl -s http://localhost:3000/agent/run \
  -H 'Content-Type: application/json' \
  -d '{"prompt":"What files are in this directory?","allowedTools":["Bash","Glob"]}'
```

Configured tools:

```bash
curl -s http://localhost:3000/agent/tools
```

Recent runs:

```bash
curl -s http://localhost:3000/agent/runs
```

The `/agent/run` response and `/agent/runs` history include `tools`, `allowedTools`, `plugins`, and `toolUses`, so you can see the tools made available to the agent, the SDK-loaded plugins reported by the initialization message, and the tools it actually called during a run. The agent container also logs the configured tool list, plugin paths, loaded plugins, and each observed tool call as they happen.

LiteLLM stores proxied request/response payloads in its spend logs with `store_prompts_in_spend_logs: true`, which enables the request/response details panel in the LiteLLM Logs UI. LiteLLM also loads `litellm/custom_callbacks.py`, which logs request-level `tools` and `tool_choice` from proxied model calls when those fields are present:

```bash
docker compose logs -f litellm
```

The Claude Agent SDK executes built-in tools such as `Read`, `Write`, `Edit`, and `Bash` in the agent process, so those actual executions are visible from the agent service logs/history rather than the LiteLLM UI.

## Environment-driven settings

Most runtime behavior is controlled from `.env`:

- `LITELLM_MODEL` is the only model setting. The Agent SDK requests this model from LiteLLM, and LiteLLM proxies the same provider model upstream.
- `LITELLM_VIRTUAL_KEY` is passed only to the Agent SDK as `ANTHROPIC_API_KEY`, so agent model calls authenticate against LiteLLM rather than Anthropic or providers directly.
- `LITELLM_MASTER_KEY` is only passed to the LiteLLM service for admin authorization.
- `AGENT_PERMISSION_MODE` controls SDK permissions. It defaults to `acceptEdits`, matching the Agent SDK quickstart.
- `AGENT_MAX_TURNS` limits how long a single agent run can continue. It defaults to `10`.
- `AGENT_MAX_THINKING_TOKENS` optionally limits the SDK model's thinking/reasoning token budget. Leave it empty to use the SDK default, or set a positive integer.
- `AGENT_STALE_RUN_SECONDS` marks old `running` rows as failed on startup or before creating a new run. It defaults to `900`.
- `AGENT_TOOLS` controls the Agent SDK tools that are available to the model. Include `Skill` when Skills are enabled and an explicit tools list is configured.
- `AGENT_ALLOWED_TOOLS` controls which available tools are auto-approved without a permission prompt.
- Plugin MCP tools are namespaced by plugin and server name. For example, a `claude-code-docs` MCP server inside `my-plugin` appears as `mcp__plugin_my-plugin_claude-code-docs__*`, not `mcp__claude-code-docs__*`.
- `AGENT_WORKDIR` controls the directory where the agent runs and creates files. In Docker, host paths under `AGENT_HOST_WORKSPACE` are mapped to `AGENT_CONTAINER_WORKSPACE`, so `/home/ishant-dere/projects/sdk-agent-skill/claude-sdk-agent-deployment/tests` resolves to `/workspace/tests`.
- `AGENT_HOST_WORKSPACE` is the host path for the repository mounted into the agent container.
- `AGENT_CONTAINER_WORKSPACE` is the matching container path for that repository mount. It defaults to `/workspace`.
- `AGENT_SKILLS` controls enabled SDK Skills. Use `all` or a comma-separated list of skill names.
- `AGENT_SETTING_SOURCES` controls SDK setting sources used for filesystem Skill discovery. Keep `user,project` to load personal and project Skills.
- `AGENT_PLUGINS` controls SDK Plugins. Use a comma-separated list of local plugin root paths, for example `./plugins/demo-plugin` or `/path/to/plugin`. Paths under `AGENT_HOST_WORKSPACE` are mapped into `AGENT_CONTAINER_WORKSPACE` before being passed to the SDK. Per-run requests can also pass `"plugins":["./plugins/demo-plugin"]`.
- Project Skills live under `.claude/skills/<skill-name>/SKILL.md`. This repo includes `.claude/skills/test-file-writer/SKILL.md` for quick Skill tool testing.
- `ANTHROPIC_BASE_URL` points the Agent SDK at LiteLLM.
- `DATABASE_URL` is used by the agent service.
- `LITELLM_DATABASE_URL` is passed to LiteLLM as `DATABASE_URL`; it uses `?schema=litellm` so LiteLLM Prisma migrations do not collide with the agent tables.
- `LITELLM_MIGRATION_DIR` points LiteLLM at a writable migration directory inside the container.
- `LITELLM_LOG` defaults to `DEBUG` for local development so LiteLLM logs show more detail about proxied model requests.
- `store_prompts_in_spend_logs` is enabled in `litellm/config.yaml` so LiteLLM's Logs UI can show request/response details for new requests.
- `litellm/config.yaml` maps `LITELLM_MODEL` directly to the same upstream model.

## LiteLLM Migration Note

If LiteLLM was already started against `postgresql://.../agentdb` without `?schema=litellm`, Prisma may have created migration metadata in the shared `public` schema. For local development, the simplest reset is:

```bash
docker compose down -v
docker compose up --build
```

This deletes the local Postgres volume. Do not use `down -v` if you need to keep existing data.
