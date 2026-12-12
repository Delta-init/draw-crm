#!/usr/bin/env bash
#
# The activity log (2026-12-12) against a throwaway mongod: saves and exports written by the server, pages and
# listening from the website, view-as never counted, the Timeline for the Super Admin only. Nothing touches a
# configured database.
#
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${ACTIVITY_LOG_MONGO_PORT:-27109}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/activity-log-check.XXXXXX")"

cleanup() {
  local code=$?
  # Some mongod builds have no --shutdown; stop it by its port instead.
  local pid
  pid="$(lsof -ti:"$PORT" -sTCP:LISTEN 2>/dev/null || true)"
  if [ -n "$pid" ]; then
    kill $pid 2>/dev/null || true
    for _ in $(seq 1 50); do kill -0 $pid 2>/dev/null || break; sleep 0.2; done
  fi
  rm -rf "$WORK"
  exit $code
}

if lsof -ti:"$PORT" >/dev/null 2>&1; then
  echo "Port $PORT is already in use. Set ACTIVITY_LOG_MONGO_PORT." >&2
  rm -rf "$WORK"
  exit 1
fi
# Only now: a port somebody else holds must make this stop, not get killed by the cleanup.
trap cleanup EXIT INT TERM

mkdir -p "$WORK/db" "$WORK/log"
mongod --dbpath "$WORK/db" --port "$PORT" --bind_ip 127.0.0.1 --fork --logpath "$WORK/log/mongod.log" >/dev/null

cd "$REPO"
MONGODB_URI="mongodb://127.0.0.1:$PORT/crm-activity-log-scratch" DOTENV_CONFIG_PATH=/nonexistent \
  bun --no-env-file run scripts/activity-log-check.ts
