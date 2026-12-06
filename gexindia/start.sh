#!/usr/bin/env bash
# One-command start: installs deps on first run, builds the UI, serves everything on :8000
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -d .venv ]; then
  python3 -m venv .venv
fi
.venv/bin/pip install -q -r backend/requirements.txt

if [ ! -d frontend/node_modules ]; then
  (cd frontend && npm install --no-audit --no-fund)
fi
(cd frontend && npx vite build)

port="${PORT:-8000}"
echo "GEX India → http://localhost:${port}"
cd backend && exec ../.venv/bin/uvicorn main:app --host 127.0.0.1 --port "$port"
