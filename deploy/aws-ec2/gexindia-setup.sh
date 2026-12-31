#!/usr/bin/env bash
# On the instance: install and start the GEX tab's backend (GEX India Pro), and turn on its nginx routes.
#
#   ~/candl-platform/deploy/aws-ec2/gexindia-setup.sh
#
# The tab's web build is not made here (building on this 2 GB machine can OOM the recorders): it arrives with
# the site bundle (build.sh -> deploy/aws-ec2/dist/gexindia). This script only needs Python.
# No key is needed: it reads Delta's public market-data API and records snapshots in /var/lib/candl/gexindia.
# Safe to re-run.
set -Eeuo pipefail

if [[ "${EUID}" -eq 0 ]]; then
  echo "Run this as your normal login user (it uses sudo where it needs to)." >&2
  exit 1
fi
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd -- "$script_dir/../.." && pwd)"
user="$(id -un)"
[[ -f "$repo/gexindia/backend/main.py" ]] || { echo "gexindia/ not found: git pull first." >&2; exit 1; }

echo "== python"
# The backend runs on a uv-managed CPython, not Ubuntu's python3: on Ubuntu's 3.14.4 the process crept upward
# (~3 MB/min after a restart, OOM-killed every ~80 min at the old 300M cap); 3.14.7 stays flat in the same test.
# uv itself lives in its own venv (~/.uvtool); the interpreter in ~/.local/share/uv/python.
py_version="${GEX_PYTHON_VERSION:-3.14.7}"
sudo apt-get install -y python3-venv >/dev/null
uv="$HOME/.uvtool/bin/uv"
if [[ ! -x "$uv" ]]; then
  python3 -m venv "$HOME/.uvtool"
  "$HOME/.uvtool/bin/pip" install -q --no-cache-dir uv
fi
"$uv" python install "$py_version" >/dev/null
py="$("$uv" python find "$py_version")"
venv="$repo/gexindia/.venv"
if [[ ! -x "$venv/bin/python" ]] || [[ "$("$venv/bin/python" -c 'import platform; print(platform.python_version())')" != "$py_version" ]]; then
  echo "building $venv on Python $py_version"
  rm -rf "$venv.new"
  "$py" -m venv "$venv.new"
  "$venv.new/bin/pip" install -q --no-cache-dir -r "$repo/gexindia/backend/requirements.txt"
  rm -rf "$venv.old"
  if [[ -d "$venv" ]]; then mv "$venv" "$venv.old"; fi
  mv "$venv.new" "$venv"
  # a venv records its own path: rebuilt at .venv.new, fix the scripts' shebangs and activate files to .venv
  grep -rlI -- "$venv.new" "$venv" | xargs -r sed -i "s#$venv.new#$venv#g"
fi
"$venv/bin/pip" install -q --no-cache-dir -r "$repo/gexindia/backend/requirements.txt"

echo "== service"
sudo install -d -o "$user" -g "$user" -m 0750 /var/lib/candl/gexindia
sed -e "s#CANDL_USER#$user#g" -e "s#CANDL_REPO#$repo#g" "$script_dir/candl-gexindia.service" | sudo tee /etc/systemd/system/candl-gexindia.service >/dev/null
sudo install -m 0644 "$script_dir/candl-gexindia-restart.service" /etc/systemd/system/candl-gexindia-restart.service
sudo install -m 0644 "$script_dir/candl-gexindia-restart.timer" /etc/systemd/system/candl-gexindia-restart.timer
sudo systemctl daemon-reload
sudo systemctl enable candl-gexindia >/dev/null
sudo systemctl enable --now candl-gexindia-restart.timer >/dev/null
sudo systemctl restart candl-gexindia

echo "== nginx"
sudo install -m 0644 "$script_dir/nginx-candl.conf" /etc/nginx/conf.d/candl.conf
sudo nginx -t
sudo systemctl reload nginx

sleep 3
printf 'candl-gexindia %s\n' "$(systemctl is-active candl-gexindia)"
curl -fsS --max-time 5 http://127.0.0.1:8790/api/status | head -c 300; echo
