#!/usr/bin/env bash
# How an OpenPocket preview starts on a warm machine (OP #597). The agent runs this in the version's folder
# with PORT, HOST, OPENPOCKET_API_PORT, OPENPOCKET_PREVIEW_TASK and the slot's settings (DATABASE_URL: the machine's own local Postgres, made first from db/schema.sql).
# The web app is served on PORT; its /api goes to the API on OPENPOCKET_API_PORT. Preview mode only: fake data, no GitHub writes.
set -euo pipefail
cd "$(dirname "$0")/.."

: "${PORT:?PORT is set by the agent}"
# DATABASE_URL is set by the agent from the contract (.openpocket/project.json "database", docs/machines.md); its seed is the start-up seed.ts.
API_PORT="${OPENPOCKET_API_PORT:-$((PORT + 2000))}"

# A preview never talks to GitHub or sends notifications (OPENPOCKET_ENV=preview), and has its own database by PREVIEW_ID.
export OPENPOCKET_ENV=preview
export PREVIEW_ID="${OPENPOCKET_PREVIEW_TASK:-dev}"
export SEED_REV="${SEED_REV:-$(git rev-parse --short HEAD 2>/dev/null || echo dev)}"
# Throwaway values for what a preview needs to boot; the slot's own settings win.
export ENCRYPTION_KEY="${ENCRYPTION_KEY:-$(printf 'preview-%s' "$PREVIEW_ID" | openssl dgst -sha256 -binary | base64)}"
export ADMIN_PASSWORD="${ADMIN_PASSWORD:-preview}"
export MCP_SECRET="${MCP_SECRET:-preview-mcp-secret}"
export HOOK_SECRET="${HOOK_SECRET:-preview-hook-secret}"
export PUBLIC_URL="${PUBLIC_URL:-http://127.0.0.1:$PORT}"

API_PID=
cleanup() { [ -n "$API_PID" ] && kill "$API_PID" 2>/dev/null || true; }
trap cleanup EXIT INT TERM

echo "Starting the API on $API_PORT"
(cd apps/api && PORT="$API_PORT" exec npx --no-install tsx src/index.ts) &
API_PID=$!

echo "Starting the web app on $PORT"
cd apps/web
OPENPOCKET_API_PORT="$API_PORT" exec npx --no-install vite --port "$PORT" --host 127.0.0.1 --strictPort
