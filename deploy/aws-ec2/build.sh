#!/usr/bin/env bash
set -Eeuo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd -- "$script_dir/../.." && pwd)"
vite="$repo_root/node_modules/.bin/vite"

if [[ ! -x "$vite" ]]; then
  echo "Vite is not installed. From the repository root, run: npm ci" >&2
  exit 1
fi

"$vite" build "$repo_root/examples/basic" \
  --config "$repo_root/examples/basic/vite.config.ts" \
  --outDir "$script_dir/dist" \
  --emptyOutDir

if [[ ! -s "$script_dir/dist/index.html" ]]; then
  echo "Build completed without producing deploy/aws-ec2/dist/index.html." >&2
  exit 1
fi

# The GEX tab (gexindia/) is its own small React app: build it into the bundle at /gexindia/.
gex="$repo_root/gexindia/frontend"
if [[ ! -d "$gex/node_modules" ]]; then (cd "$gex" && npm ci --no-audit --no-fund); fi
(cd "$gex" && node node_modules/vite/bin/vite.js build --outDir "$script_dir/dist/gexindia" --emptyOutDir)
if [[ ! -s "$script_dir/dist/gexindia/index.html" ]]; then
  echo "The GEX tab build did not produce dist/gexindia/index.html." >&2
  exit 1
fi
