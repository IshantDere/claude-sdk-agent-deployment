#!/usr/bin/env bash
set -euo pipefail

if [ -f .env ]; then
  set -a
  . ./.env
  set +a
fi

AGENT_PORT="${AGENT_PORT:-3000}"
AGENT_PROMPT="${AGENT_PROMPT:-Create a fastapi file in the current workspace.}"
AGENT_REBUILD="${AGENT_REBUILD:-0}"
AGENT_WAIT="${AGENT_WAIT:-0}"
AGENT_HTTP_TIMEOUT="${AGENT_HTTP_TIMEOUT:-180}"
AGENT_RUN_MAX_TURNS="${AGENT_RUN_MAX_TURNS:-4}"
ESCAPED_PROMPT="${AGENT_PROMPT//\\/\\\\}"
ESCAPED_PROMPT="${ESCAPED_PROMPT//\"/\\\"}"
ESCAPED_PROMPT="${ESCAPED_PROMPT//$'\n'/\\n}"

if [ "${AGENT_REBUILD}" = "1" ]; then
  docker compose up -d --build
else
  COMPOSE_SERVICES="$(docker compose config --services | sort)"
  RUNNING_SERVICES="$(docker compose ps --services --filter status=running | sort)"

  if [ "${COMPOSE_SERVICES}" = "${RUNNING_SERVICES}" ]; then
    echo "Docker compose services are already running; skipping rebuild/recreate."
  else
    docker compose up -d --build
  fi
fi

for _ in $(seq 1 60); do
  if curl -fsS "http://localhost:${AGENT_PORT}/health" >/dev/null 2>&1; then
    break
  fi
  sleep 2
done

curl -fsS "http://localhost:${AGENT_PORT}/health" >/dev/null

if [ "${AGENT_WAIT}" = "1" ]; then
  WAIT_JSON=true
else
  WAIT_JSON=false
fi

curl -sS --max-time "${AGENT_HTTP_TIMEOUT}" "http://localhost:${AGENT_PORT}/agent/run" \
  -H "Content-Type: application/json" \
  -d "{\"prompt\":\"${ESCAPED_PROMPT}\",\"wait\":${WAIT_JSON},\"maxTurns\":${AGENT_RUN_MAX_TURNS}}"

echo
