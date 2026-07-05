#!/usr/bin/env bash
set -euo pipefail

if [ -f .env ]; then
  set -a
  . ./.env
  set +a
fi

AGENT_PORT="${AGENT_PORT:-3000}"
AGENT_PROMPT="${AGENT_PROMPT:-Use the plugins docs MCP server to explain what hooks are in Claude Code.}"
AGENT_WAIT="${AGENT_WAIT:-1}"
AGENT_HTTP_TIMEOUT="${AGENT_HTTP_TIMEOUT:-180}"
AGENT_RUN_MAX_TURNS="${AGENT_RUN_MAX_TURNS:-4}"
AGENT_RUN_OUTPUT_MAX_CHARS="${AGENT_RUN_OUTPUT_MAX_CHARS:-20000}"

if [[ ! "${AGENT_RUN_OUTPUT_MAX_CHARS}" =~ ^[0-9]+$ ]]; then
  echo "AGENT_RUN_OUTPUT_MAX_CHARS must be a non-negative integer" >&2
  exit 1
fi

ESCAPED_PROMPT="${AGENT_PROMPT//\\/\\\\}"
ESCAPED_PROMPT="${ESCAPED_PROMPT//\"/\\\"}"
ESCAPED_PROMPT="${ESCAPED_PROMPT//$'\n'/\\n}"

if [ "${AGENT_WAIT}" = "1" ]; then
  WAIT_JSON=true
else
  WAIT_JSON=false
fi

RESPONSE="$(curl -sS --max-time "${AGENT_HTTP_TIMEOUT}" "http://localhost:${AGENT_PORT}/agent/run" \
  -H "Content-Type: application/json" \
  -d "{\"prompt\":\"${ESCAPED_PROMPT}\",\"wait\":${WAIT_JSON},\"maxTurns\":${AGENT_RUN_MAX_TURNS}}")"

if [ "${AGENT_RUN_OUTPUT_MAX_CHARS}" -gt 0 ] && [ "${#RESPONSE}" -gt "${AGENT_RUN_OUTPUT_MAX_CHARS}" ]; then
  printf "%s\n" "${RESPONSE:0:AGENT_RUN_OUTPUT_MAX_CHARS}"
  printf "\n...[truncated to %s chars; set AGENT_RUN_OUTPUT_MAX_CHARS=0 for full output]\n" "${AGENT_RUN_OUTPUT_MAX_CHARS}"
else
  printf "%s\n" "${RESPONSE}"
fi
