# CandL Telegram signal bot

Posts signals for **gold (XAUT), BTC and ETH only** to a **private** Telegram channel, each as a chart image plus a
short caption with the entry, stop and targets. It reads the same indicator code the chart uses, so what it posts is
what you would see on the chart.

By default it posts **SUPER INDIBOT only**:

| Message | What it shows |
|---|---|
| 🤖 SUPER INDIBOT signal | BUY / SELL at the bar close (EMA 11 / EMA 34 crossover), ATR stop, targets, and the profit / loss of the previous signal, treated as held until this one |
| 📊 Daily results | once a day just before gold's new session (17:55 New York): per market, signals closed, how many were profitable and lost, win %, points captured, and the trade still open |

Eagle Scalping pivots, Volume Footprint setups and 1H/4H blocks still work and can be turned back on in the config.

## One-time setup

1. In Telegram, message **@BotFather** → `/newbot` → pick a name → copy the **token** (looks like `123456:ABC…`).
2. Create a **private channel**, then *Administrators → Add administrator → your bot* (it needs to post).
3. Get the channel id: post any message in the channel, then open
   `https://api.telegram.org/bot<TOKEN>/getUpdates` in a browser. Look for `"chat":{"id":-100…}`. That number
   (including the `-100`) is the chat id.
4. On the instance, from the repo folder: `./deploy/aws-ec2/telegram-setup.sh` and paste the token and chat id when
   asked. It stores them in `/etc/candl/telegram.env` (root-only), installs the bot and starts it. You should get a
   "CandL signal bot online" message within a minute.

The token is only ever read from that file. It is never printed, logged or committed.

## Choosing what it watches

Copy `bot/config.example.json` to `bot/config.json` and edit it (the file is git-ignored). Then
`sudo systemctl restart candl-telegram`.

```json
{
  "symbols": ["XAUTUSD", "BTCUSD", "ETHUSD"],
  "pollSec": 30,
  "indibot":   [{ "tf": "5m" }],
  "eagle":     [],
  "footprint": [],
  "blocks":    null,
  "summary":   { "time": "17:55", "timeZone": "America/New_York" }
}
```

* `summary` posts the daily results at `time` in `timeZone`, covering the 24 hours before it. `null` turns it off.
  Each signal counts as a trade held until the next posted signal; points are the price move between the two
  entries, before fees. `node bot/telegramBot.mjs --dry-run --summary` writes the last 24 hours' summary to `bot/out/`.
* To turn the other alerts back on, give them entries, e.g. `"eagle": [{ "tf": "15m", "mode": "Scalping" }]`,
  `"footprint": [{ "tf": "5m" }]`, `"blocks": { "tf": "1h" }`.

* `symbols` can only list `XAUTUSD`, `BTCUSD`, `ETHUSD`. Anything else is rejected at start-up.
* **Posting days.** `weekdaysOnly` (default `["XAUTUSD"]`) lists symbols posted Monday to Friday only; the days are counted in
  `scheduleTimezone` (default `Asia/Kolkata`, so gold is silent from Saturday 00:00 to Sunday 23:59 IST). BTC and ETH post every day.
  A gold signal that forms on a weekend is dropped, not saved up for Monday.
* `style` is `"simple"` (short plain trade calls, the default) or `"detailed"` (the full technical caption).
* `eagle` modes: `Aggressive`, `Scalping`, `Day`, `Swing`, `Lazy` (the indicator's own settings). Timeframes: `1m 3m 5m 15m 30m 1h 2h 4h`.
* `footprint` setups default to the two the study kept: `absorb` and `trap`. Add `"setups": {"stack": true, "diverge": true}` to turn the others on.
* **How chatty it is.** 3m and 5m are on by default. On gold alone, per trading day, 3m SUPER INDIBOT fires ~16 times
  and 3m Eagle ~26; 5m SUPER INDIBOT ~10 and 5m Eagle ~15 (BTC and ETH trade every day and are usually busier). The fast
  Eagle watchers therefore carry `"skipSpent": true` (only signals whose first target is not yet reached). To quiet the
  channel, delete the `3m` entries, or keep one timeframe per indicator, then restart the service.
* `skipSpent` can be set per Eagle watcher; `eagleSkipSpent` is the default for watchers that do not set it.
* **Eagle is a lagging indicator.** It confirms a pivot only after half its window has passed (30 bars in Scalping
  mode), so price has usually moved already: on 15m gold, TP1 was already reached in about 64% of signals at the moment
  they confirmed. Each Eagle post says **Fresh** (no target reached yet) or **Late** (some already behind price).
  Set `"eagleSkipSpent": true` to post only the Fresh ones.

## Testing without Telegram

```sh
node bot/telegramBot.mjs --dry-run --once
```
Evaluates once and writes the images and captions to `bot/out/` instead of sending. To replay the past:

```sh
node bot/telegramBot.mjs --dry-run --once --asof 2026-11-18T10:00:00Z --lookback-hours 24 --tape-dir server-data/<export>/tape
```

`node bot/telegramBot.mjs --test` sends a single test message to the channel (needs the token and chat id in the environment).

## Operating it

```sh
systemctl status candl-telegram          # is it running
journalctl -u candl-telegram -f          # what it is doing
sudo systemctl restart candl-telegram    # after editing bot/config.json
```
* It remembers what it already sent in `/var/lib/candl/telegram/state.json`, so a restart never repeats a signal.
* On the very first start it posts nothing from the past: it only reports signals that form after it started.
* The service is capped at 450 MB of memory so it can never starve the recorders.

## Notes and limits

* These are the indicators' signals, not advice. Nothing here has been shown to be profitable after costs; use the
  stop and targets as the indicators define them, and size your own risk.
* Footprint alerts read the tape recorder's daily files (`/var/lib/candl/tape/<SYMBOL>/<day>.ndjson`) directly, a
  line at a time, so they need `candl-tape` recording on the same machine but never ask it for anything.
* The bot is deliberately light: it holds only the last ~100 footprint bars and ~720 candles per market, and the
  service is capped at 450 MB.
