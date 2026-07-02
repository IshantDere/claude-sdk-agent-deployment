#!/usr/bin/env bash
set -euo pipefail

if [ -f .env ]; then
  set -a
  . ./.env
  set +a
fi

AGENT_PORT="${AGENT_PORT:-3000}"
AGENT_PROMPT="${AGENT_PROMPT:-Create a hi.py in the current workspace.}"
ESCAPED_PROMPT="${AGENT_PROMPT//\\/\\\\}"
ESCAPED_PROMPT="${ESCAPED_PROMPT//\"/\\\"}"
ESCAPED_PROMPT="${ESCAPED_PROMPT//$'\n'/\\n}"

docker compose up -d --build

for _ in $(seq 1 60); do
  if curl -fsS "http://localhost:${AGENT_PORT}/health" >/dev/null 2>&1; then
    break
  fi
  sleep 2
done

curl -fsS "http://localhost:${AGENT_PORT}/health" >/dev/null

curl -sS "http://localhost:${AGENT_PORT}/agent/run" \
  -H "Content-Type: application/json" \
  -d "{\"prompt\":\"${ESCAPED_PROMPT}\"}"

echo
