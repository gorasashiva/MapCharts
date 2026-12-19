"""FastAPI app: REST API for the board + serves the built frontend."""
from __future__ import annotations

import asyncio
import json
import logging
import os
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from config import IST, ROOT
from delta import DataError
from alerts import window_text
from engine import Engine, market_open

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
# httpx logs every request URL, and a Telegram URL carries the bot token: keep those lines out of the journal
logging.getLogger("httpx").setLevel(logging.WARNING)
engine = Engine()


@asynccontextmanager
async def lifespan(app: FastAPI):
    task = asyncio.create_task(engine.run())
    yield
    task.cancel()
    await engine.client.close()


app = FastAPI(title="GEX", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:5173"], allow_methods=["*"], allow_headers=["*"])


async def _guard(coro):
    try:
        return await coro
    except KeyError as e:
        raise HTTPException(404, str(e))
    except DataError as e:
        if e.rate_limited:
            raise HTTPException(429, "Delta rate limit reached; data will refresh automatically in a few seconds.")
        raise HTTPException(502, f"Delta API error: {e}")
    except RuntimeError as e:
        raise HTTPException(503, str(e))


@app.get("/api/status")
async def status():
    return {
        "mode": engine.mode,
        "market_open": market_open(None),
        "markets": {"XAUT": window_text("XAUT")},
        "now": datetime.now(IST).isoformat(),
        "errors": engine.errors,
        "last_poll": engine.last_poll,
        "poll_symbols": engine.settings["poll_symbols"],
        "source": "Delta Exchange India",
    }


@app.get("/api/symbols")
async def symbols():
    return await _guard(engine.symbols())


@app.get("/api/expiries")
async def expiries(symbol: str):
    return await _guard(engine.expiries(symbol))


@app.get("/api/board")
async def board(symbol: str, expiry: str | None = None):
    return await _guard(engine.board(symbol, expiry))


@app.get("/api/history")
async def history(symbol: str, expiry: str, strike: float, day: str | None = None):
    days = engine.store.days(symbol, expiry)
    day = day or (days[-1] if days else datetime.now(IST).date().isoformat())
    return {"day": day, "days": days, "strike": strike,
            "points": engine.store.strike_history(symbol, expiry, day, strike)}


@app.get("/api/replay/index")
async def replay_index():
    """Recorded sessions grouped by day → [{day, sessions: [{symbol, expiry, src, count, start, end}]}]."""
    days: dict[str, list] = {}
    for r in engine.store.replay_index():
        days.setdefault(r.pop("day"), []).append(r)
    return [{"day": d, "sessions": v} for d, v in days.items()]


@app.get("/api/replay/times")
async def replay_times(symbol: str, expiry: str, day: str):
    return engine.store.times(symbol, expiry, day)


@app.get("/api/replay/board")
async def replay_board(symbol: str, expiry: str, day: str, ts: float | None = None):
    return await _guard(asyncio.to_thread(engine.replay_board, symbol, expiry, day, ts))


@app.get("/api/candles")
async def candles(symbol: str, interval: int = 1, day: str | None = None):
    if interval not in (1, 3, 5, 15, 30, 60):
        raise HTTPException(400, "interval must be one of 1,3,5,15,30,60")
    if day:
        return await _guard(engine.day_candles(symbol, interval, day))
    return await _guard(engine.candles(symbol, interval))


@app.get("/api/dayopen")
async def dayopen(symbol: str):
    return await _guard(engine.day_open(symbol))


# The Telegram bot's GEX posts (bot/telegramBot.mjs appends each one to this log), shown briefly on the chart
BOT_ALERTS_LOG = Path(os.environ.get("BOT_ALERTS_LOG", "/var/lib/candl/telegram/gex-forward.ndjson"))


def recent_bot_alerts(symbol: str, seconds: int, log: Path = BOT_ALERTS_LOG) -> list[dict]:
    """Posts for `symbol` (XAUT / BTC / ETH) logged in the last `seconds`, newest first, each with its age."""
    try:
        with log.open("rb") as f:
            f.seek(0, os.SEEK_END)
            size = f.tell()
            f.seek(max(0, size - 65536))
            tail = f.read().decode("utf-8", "replace").splitlines()
    except OSError:
        return []
    now = datetime.now(timezone.utc)
    out = []
    for line in tail:
        try:
            r = json.loads(line)
            logged = datetime.fromisoformat(str(r["loggedAt"]).replace("Z", "+00:00"))
        except (ValueError, KeyError, TypeError):
            continue  # the first line of the tail may be cut
        age = (now - logged).total_seconds()
        if r.get("symbol") == f"{symbol}USD" and -60 <= age < seconds:
            out.append({**r, "age_s": max(0, round(age))})
    return out[::-1]


@app.get("/api/bot-alerts")
async def bot_alerts(symbol: str, minutes: int = 5):
    return recent_bot_alerts(symbol, min(max(minutes, 1), 60) * 60)


@app.get("/api/settings")
async def get_settings():
    return engine.public_settings()


@app.post("/api/settings")
async def post_settings(patch: dict):
    await engine.reconfigure(patch)
    result = {"settings": engine.public_settings(), "mode": engine.mode, "check": None}
    try:
        coins = await engine.symbols()
        result["check"] = {"ok": True, "message": f"Delta Exchange options: {', '.join(c['symbol'] for c in coins)}"}
    except Exception as e:
        result["check"] = {"ok": False, "message": str(e)}
    return result


dist = ROOT / "frontend" / "dist"
if dist.exists():
    app.mount("/", StaticFiles(directory=dist, html=True), name="ui")
