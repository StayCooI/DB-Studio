#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

WEB_PORT="${WEB_PORT:-5174}"
BACKEND_PID=""
FRONTEND_PID=""
MYSQL_OWNER="--owner=$(node -p 'require("node:crypto").randomBytes(24).toString("hex")')"

cleanup() {
  echo ""
  echo "[DB Studio] Stopping SQL Lab services..."
  if [[ -n "$FRONTEND_PID" ]] && kill -0 "$FRONTEND_PID" 2>/dev/null; then
    kill "$FRONTEND_PID" 2>/dev/null || true
    wait "$FRONTEND_PID" 2>/dev/null || true
  fi
  if [[ -n "$BACKEND_PID" ]] && kill -0 "$BACKEND_PID" 2>/dev/null; then
    kill "$BACKEND_PID" 2>/dev/null || true
    wait "$BACKEND_PID" 2>/dev/null || true
  fi
  node scripts/mysql-sandbox.mjs stop "$MYSQL_OWNER" || true
  echo "[DB Studio] Development launcher stopped."
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

echo "[DB Studio] 1/3 Starting isolated MySQL 8.4 instance..."
node scripts/mysql-sandbox.mjs start "$MYSQL_OWNER"

echo "[DB Studio] 2/3 Starting Fastify SQL Runner on http://127.0.0.1:3100 ..."
node server/src/index.ts &
BACKEND_PID=$!

for _ in $(seq 1 30); do
  if curl -sSf "http://127.0.0.1:3100/api/v1/health" >/dev/null 2>&1; then
    break
  fi
  sleep 0.25
done

echo "[DB Studio] 3/3 Starting Vite frontend on http://127.0.0.1:${WEB_PORT} ..."
npx vite --host 127.0.0.1 --port "$WEB_PORT" &
FRONTEND_PID=$!

echo "[DB Studio] SQL Lab ready at http://127.0.0.1:${WEB_PORT}/#/sql"
echo "[DB Studio] Press Ctrl+C to stop frontend, backend, and isolated MySQL."
wait "$FRONTEND_PID"
