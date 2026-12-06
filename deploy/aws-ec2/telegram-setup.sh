#!/usr/bin/env bash
# On the instance: connect the signal bot to your private Telegram channel and start it.
#
#   ~/candl-platform/deploy/aws-ec2/telegram-setup.sh             # asks for the bot token and the chat id
#   ~/candl-platform/deploy/aws-ec2/telegram-setup.sh --restart   # no questions: reinstall dependencies and the unit, restart
#
# Get the token from @BotFather (/newbot) and the chat id of your private channel (see bot/README.md).
# They are stored in /etc/candl/telegram.env, readable by root only, and are never printed or logged.
# Safe to re-run: it checks the token with Telegram before saving anything, and replaces the old values.
set -Eeuo pipefail

if [[ "${EUID}" -eq 0 ]]; then
  echo "Run this as your normal login user (it uses sudo where it needs to)." >&2
  exit 1
fi

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd -- "$script_dir/../.." && pwd)"
env_file=/etc/candl/telegram.env
unit=/etc/systemd/system/candl-telegram.service

[[ -f "$repo/bot/telegramBot.mjs" ]] || { echo "bot/telegramBot.mjs not found: git pull first." >&2; exit 1; }
if ! node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=18)?0:1)'; then
  echo "Node 22.18 or newer is needed (the bot imports .ts files); found $(node -v)." >&2
  exit 1
fi

# ---- 1. the bot's own dependencies (one small package, separate from the chart app's) -----------------------------
lock_hash="$(shasum -a 256 "$repo/bot/package-lock.json" | cut -d' ' -f1)"
stamp="$repo/bot/node_modules/.candl-lock-hash"
if [[ ! -d "$repo/bot/node_modules/@napi-rs" || "$(cat "$stamp" 2>/dev/null)" != "$lock_hash" ]]; then
  echo "== installing the bot's dependencies"
  (cd "$repo/bot" && npm ci --omit=dev --no-audit --no-fund)
  echo "$lock_hash" > "$stamp"
fi

# ---- 2. the token and the chat id ------------------------------------------------------------------------------------
if [[ "${1:-}" != "--restart" || ! -f "$env_file" ]]; then
  echo
  echo "Paste the bot token from @BotFather (nothing is shown as you type), then press Enter."
  read -rsp "Bot token: " token
  echo
  read -rp "Chat id of your private channel (e.g. -1001234567890): " chat_id
  [[ -n "$token" && -n "$chat_id" ]] || { echo "Both are required." >&2; exit 1; }
  [[ "$chat_id" =~ ^-?[0-9]+$ || "$chat_id" =~ ^@[A-Za-z0-9_]+$ ]] || { echo "The chat id should look like -1001234567890." >&2; exit 1; }

  # ask Telegram who the token belongs to; the URL goes through stdin so it never shows in `ps`
  me="$(curl -fsS --max-time 15 -K - <<<"url = \"https://api.telegram.org/bot${token}/getMe\"" 2>/dev/null || true)"
  if [[ "$me" != *'"ok":true'* ]]; then
    echo "Telegram did not accept that token. Check it and try again (nothing was saved)." >&2
    exit 1
  fi
  echo "Token accepted for: $(printf '%s' "$me" | sed -n 's/.*"username":"\([^"]*\)".*/@\1/p')"

  sudo install -d -m 0755 /etc/candl
  printf 'TELEGRAM_BOT_TOKEN=%s\nTELEGRAM_CHAT_ID=%s\n' "$token" "$chat_id" | sudo sh -c "umask 077; cat > '$env_file'"
  sudo chown root:root "$env_file"
  sudo chmod 600 "$env_file"
  unset token
  echo "Saved to $env_file (root-only)."
fi

# ---- 3. the service ---------------------------------------------------------------------------------------------------
sudo install -d -o "$USER" -g "$USER" -m 0755 /var/lib/candl/telegram
sed -e "s#CANDL_USER#$USER#g" -e "s#CANDL_REPO#$repo#g" "$script_dir/candl-telegram.service" | sudo tee "$unit" >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable candl-telegram >/dev/null 2>&1
sudo systemctl restart candl-telegram

sleep 6
echo
systemctl is-active candl-telegram || true
journalctl -u candl-telegram --no-pager -n 8 2>/dev/null | cut -c1-200 || true
echo
echo "You should see 'CandL signal bot online' in your channel within a minute."
echo "  logs:    journalctl -u candl-telegram -f"
echo "  config:  copy bot/config.example.json to bot/config.json, edit, then: sudo systemctl restart candl-telegram"
