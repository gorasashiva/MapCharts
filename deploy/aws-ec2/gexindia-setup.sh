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
sudo apt-get install -y python3-venv >/dev/null
if [[ ! -x "$repo/gexindia/.venv/bin/python" ]]; then python3 -m venv "$repo/gexindia/.venv"; fi
"$repo/gexindia/.venv/bin/pip" install -q --no-cache-dir -r "$repo/gexindia/backend/requirements.txt"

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
