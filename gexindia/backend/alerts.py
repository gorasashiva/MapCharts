"""Gold's trading window and the day-open GEX alert on Telegram.

Gold (Tether Gold on Delta) is shown only while the gold market is open: from Sunday 6 pm New York time (Monday
04:30 IST in winter, 03:30 IST in summer) to Friday 5 pm New York time. BTC and ETH trade all week. The windows are
worked out in New York time through the timezone database, so daylight saving moves them by itself.

At each coin's daily open (gold: 6 pm New York on Sunday to Thursday; BTC and ETH: 00:00 UTC) one message goes to
Telegram, only when calls outweigh puts or puts outweigh calls by 2x or more: the ratio, the price, and the three
strikes with the most call gamma and the three with the most put gamma. The token and chat id come from the
environment (TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID) and are never logged.

The alert is OFF unless GEX_TELEGRAM_ALERTS=1 is set: the Telegram channel carries SUPER INDIBOT signals only.
"""
from __future__ import annotations

import json
import logging
import os
from datetime import datetime, time as dtime, timedelta, timezone
from zoneinfo import ZoneInfo

import httpx

from config import DATA_DIR, IST

log = logging.getLogger("gex.alerts")
NY = ZoneInfo("America/New_York")
NAMES = {"XAUT": "Gold", "BTC": "BTC", "ETH": "ETH"}
ALERT_COINS = ("XAUT", "BTC", "ETH")
RATIO_MIN = 2.0
GRACE = 30 * 60  # an open is alerted for up to 30 minutes after it happens (covers a restart), never later
STATE_FILE = DATA_DIR / "alerts.json"


# ---------------------------------------------------------------- gold's trading window --------------------------
def gold_open(now: datetime | None = None) -> bool:
    """Sunday 18:00 New York to Friday 17:00 New York."""
    ny = (now or datetime.now(timezone.utc)).astimezone(NY)
    wd, t = ny.weekday(), ny.time()  # Monday = 0 ... Sunday = 6
    if wd == 5:
        return False
    if wd == 6:
        return t >= dtime(18, 0)
    if wd == 4:
        return t < dtime(17, 0)
    return True


def _next(now: datetime, weekday: int, at: dtime) -> datetime:
    ny = now.astimezone(NY)
    d = ny.replace(hour=at.hour, minute=at.minute, second=0, microsecond=0) + timedelta(days=(weekday - ny.weekday()) % 7)
    if d <= ny:
        d += timedelta(days=7)
    return d


def market_open(symbol: str | None, now: datetime | None = None) -> bool:
    return gold_open(now) if symbol == "XAUT" else True


def window_text(symbol: str, now: datetime | None = None) -> dict | None:
    """What to tell the user about gold's hours: opens / closes, in IST, for the coming week."""
    if symbol != "XAUT":
        return None
    now = now or datetime.now(timezone.utc)
    opens = _next(now, 6, dtime(18, 0))
    closes = _next(opens, 4, dtime(17, 0))
    f = lambda d: d.astimezone(IST).strftime("%a %H:%M IST")  # noqa: E731
    return {"open": gold_open(now), "reopens": f(opens), "closes": f(closes),
            "week": f"{f(opens)} (Sunday 6 pm New York) to {f(closes)} (Friday 5 pm New York)"}


# ---------------------------------------------------------------- day-open times ---------------------------------
def last_day_open(symbol: str, now: datetime | None = None) -> int | None:
    """Epoch seconds of the most recent daily open that counts for `symbol`, or None."""
    now = now or datetime.now(timezone.utc)
    if symbol == "XAUT":
        ny = now.astimezone(NY)
        start = ny.replace(hour=18, minute=0, second=0, microsecond=0)
        if start > ny:
            start -= timedelta(days=1)
        return int(start.timestamp()) if start.weekday() in (6, 0, 1, 2, 3) else None  # Sunday to Thursday evening
    start = now.astimezone(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
    return int(start.timestamp())


# ---------------------------------------------------------------- the message ------------------------------------
def usd(v: float) -> str:
    a = abs(v)
    s = f"{a / 1e9:.2f}B" if a >= 1e9 else f"{a / 1e6:.2f}M" if a >= 1e6 else f"{a / 1e3:.1f}K" if a >= 1e3 else f"{a:.0f}"
    return "$" + s


def num(v: float) -> str:
    return f"{v:,.2f}".rstrip("0").rstrip(".") if v != int(v) else f"{int(v):,}"


def ratio_of(board: dict) -> tuple[float, str] | None:
    c, p = board["totals"]["call_gex"], board["totals"]["put_gex"]
    if c <= 0 or p <= 0:
        return None
    return (max(c, p) / min(c, p), "calls" if c >= p else "puts")


def build_message(symbol: str, board: dict, open_ts: int) -> str | None:
    """The alert text, or None when neither side is at least twice the other."""
    r = ratio_of(board)
    if not r or r[0] < RATIO_MIN:
        return None
    ratio, heavy = r
    t = board["totals"]
    top = lambda key: sorted(board["strikes"], key=lambda s: -s[key])[:3]  # noqa: E731
    row = lambda s, key: f"  {num(s['strike'])}  {usd(s[key])}" + ("  (above price)" if s["strike"] > board["spot"] else "  (below price)")  # noqa: E731
    when = datetime.fromtimestamp(open_ts, IST).strftime("%a %d %b %H:%M IST")
    meaning = ("Calls are heavier: dealers tend to lean against moves, so price is usually held in a range."
               if heavy == "calls" else "Puts are heavier: dealers tend to chase moves, so a break can run further.")
    return "\n".join([
        f"GEX at the day open · {NAMES.get(symbol, symbol)} · {when}",
        f"Expiry {board['expiry']} · price {num(board['spot'])}",
        f"{heavy.capitalize()} outweigh {'puts' if heavy == 'calls' else 'calls'} {ratio:.2f}x "
        f"(calls {usd(t['call_gex'])} vs puts {usd(t['put_gex'])})",
        "",
        "Top 3 call gamma levels:",
        *[row(s, "call_gex") for s in top("call_gex")],
        "Top 3 put gamma levels:",
        *[row(s, "put_gex") for s in top("put_gex")],
        "",
        meaning,
    ])


# ---------------------------------------------------------------- sending ----------------------------------------
async def send(text: str) -> bool:
    token, chat = os.getenv("TELEGRAM_BOT_TOKEN", ""), os.getenv("TELEGRAM_CHAT_ID", "")
    if not token or not chat:
        log.warning("Telegram is not configured; alert not sent")
        return False
    try:
        async with httpx.AsyncClient(timeout=20) as http:
            r = await http.post(f"https://api.telegram.org/bot{token}/sendMessage", json={"chat_id": chat, "text": text})
        if r.status_code != 200:
            log.warning("Telegram answered HTTP %s", r.status_code)  # never log the URL: it contains the token
            return False
        return True
    except httpx.HTTPError as e:
        log.warning("Telegram send failed: %s", type(e).__name__)
        return False


def _load() -> dict:
    try:
        return json.loads(STATE_FILE.read_text())
    except (OSError, ValueError):
        return {}


def _save(state: dict) -> None:
    keep = dict(sorted(state.items())[-60:])
    STATE_FILE.write_text(json.dumps(keep))


async def check_open_alerts(engine, now: datetime | None = None) -> None:
    """Called from the poller. One look per coin per daily open; a failed send is retried until the grace period ends."""
    if os.getenv("GEX_TELEGRAM_ALERTS", "0") != "1":
        return
    now = now or datetime.now(timezone.utc)
    state = _load()
    changed = False
    for sym in ALERT_COINS:
        open_ts = last_day_open(sym, now)
        if open_ts is None or not (0 <= now.timestamp() - open_ts <= GRACE):
            continue
        key = f"{sym}|{open_ts}"
        if key in state:
            continue
        try:
            board = engine.boards.get((sym, await engine.nearest_expiry(sym)))
            if board is None or now.timestamp() - board["ts"] > 120:
                board = await engine.refresh(sym, await engine.nearest_expiry(sym))
        except Exception as e:  # noqa: BLE001 - try again on the next poll
            log.warning("open alert %s: no board yet (%s)", sym, e)
            continue
        text = build_message(sym, board, open_ts)
        if text is None:
            state[key] = "below 2x"
            changed = True
            log.info("open alert %s: below 2x, nothing to send", sym)
        elif await send(text):
            state[key] = "sent"
            changed = True
            log.info("open alert %s sent", sym)
    if changed:
        _save(state)
