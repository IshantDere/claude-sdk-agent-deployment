#!/usr/bin/env bash
set -euo pipefail

if [ -f .env ]; then
  set -a
  . ./.env
  set +a
fi

AGENT_PORT="${AGENT_PORT:-3000}"
AGENT_PROMPT="${AGENT_PROMPT:-Use the test-file-writer skill and tell me how it uses.}"
AGENT_WAIT="${AGENT_WAIT:-1}"
AGENT_HTTP_TIMEOUT="${AGENT_HTTP_TIMEOUT:-180}"
AGENT_RUN_MAX_TURNS="${AGENT_RUN_MAX_TURNS:-4}"

ESCAPED_PROMPT="${AGENT_PROMPT//\\/\\\\}"
ESCAPED_PROMPT="${ESCAPED_PROMPT//\"/\\\"}"
ESCAPED_PROMPT="${ESCAPED_PROMPT//$'\n'/\\n}"

if [ "${AGENT_WAIT}" = "1" ]; then
  WAIT_JSON=true
else
  WAIT_JSON=false
fi

curl -sS --max-time "${AGENT_HTTP_TIMEOUT}" "http://localhost:${AGENT_PORT}/agent/run" \
  -H "Content-Type: application/json" \
  -d "{\"prompt\":\"${ESCAPED_PROMPT}\",\"wait\":${WAIT_JSON},\"maxTurns\":${AGENT_RUN_MAX_TURNS}}"

echo
