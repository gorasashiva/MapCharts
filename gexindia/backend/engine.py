"""Board engine: polls the Delta option chains, computes GEX once, persists snapshots, enriches views."""
from __future__ import annotations

import asyncio
import logging
import time
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from config import IST, load_settings, save_settings
from delta import DEFAULT_SETTLE_HOUR_UTC, DeltaClient
from alerts import check_open_alerts, market_open as _market_open
from gex import compute_board, years_to_expiry
from store import Store

log = logging.getLogger("gex")

SAVE_EVERY = 60.0  # seconds between stored snapshots per (coin, expiry); the live board itself refreshes every few seconds
KEEP_DAYS = 30


def market_open(symbol: str | None = None, now: datetime | None = None) -> bool:
    """BTC and ETH options trade around the clock; gold only inside its weekly window (alerts.py)."""
    return _market_open(symbol, now)


def default_settle(symbol: str, expiry: str) -> datetime:
    d = date.fromisoformat(expiry)
    return datetime(d.year, d.month, d.day, DEFAULT_SETTLE_HOUR_UTC.get(symbol, 12), tzinfo=timezone.utc)


class Engine:
    def __init__(self):
        self.settings = load_settings()
        self.store = Store()
        self.client = DeltaClient()
        self.boards: dict[tuple[str, str], dict] = {}
        self.expiry_cache: dict[str, tuple[float, list[str]]] = {}
        self.candle_cache: dict[tuple, tuple[float, list]] = {}
        self.errors: dict[str, str] = {}
        self.locks: dict[tuple, asyncio.Lock] = {}
        self.last_poll: float | None = None
        self.last_saved: dict[tuple[str, str], float] = {}
        self.settles: dict[tuple[str, str], datetime] = {}
        self.steps: dict[str, float] = {}

    # ---------- configuration ----------
    @property
    def mode(self) -> str:
        return self.client.mode

    async def reconfigure(self, patch: dict) -> None:
        s = self.settings
        if isinstance(patch.get("poll_symbols"), list):
            s["poll_symbols"] = [str(x) for x in patch["poll_symbols"]]
        if "poll_expiries" in patch:
            s["poll_expiries"] = max(1, min(8, int(patch["poll_expiries"])))
        if "risk_free_rate" in patch:
            s["risk_free_rate"] = float(patch["risk_free_rate"])
        save_settings(s)
        self.boards.clear()
        self.expiry_cache.clear()
        self.candle_cache.clear()
        self.errors.clear()

    def public_settings(self) -> dict:
        return dict(self.settings)

    # ---------- data ----------
    async def symbols(self) -> list[dict]:
        """Every coin Delta currently lists options on."""
        assets = await self.client.assets()
        for k, v in assets.items():
            self.steps[k] = v["step"]
        return [{"symbol": k, "lot": 1, "step": v["step"], "spot": v["spot"]} for k, v in sorted(assets.items())]

    async def expiries(self, symbol: str) -> list[str]:
        hit = self.expiry_cache.get(symbol)
        if hit and time.time() - hit[0] < 120:
            return hit[1]
        exps = await self.client.expiries(symbol)
        self.expiry_cache[symbol] = (time.time(), exps)
        return exps

    async def nearest_expiry(self, symbol: str) -> str:
        exps = await self.expiries(symbol)
        if not exps:
            raise RuntimeError(f"No upcoming expiry for {symbol}")
        return exps[0]

    async def refresh(self, symbol: str, expiry: str) -> dict:
        spot, rows = await self.client.option_chain(symbol, expiry)
        if not rows or spot <= 0:
            raise RuntimeError(f"Empty option chain for {symbol} {expiry}")
        settle = await self.client.settlement(symbol, expiry)
        self.settles[(symbol, expiry)] = settle
        gaps = sorted({round(b["strike"] - a["strike"], 8) for a, b in zip(rows, rows[1:]) if b["strike"] > a["strike"]})
        if gaps:
            self.steps[symbol] = gaps[0]
        board = compute_board(symbol, expiry, settle, spot, rows, float(self.settings["risk_free_rate"]))
        key = (symbol, expiry)
        if market_open(symbol) and board["ts"] - self.last_saved.get(key, 0) >= SAVE_EVERY:
            self.store.save(board, src="live")
            self.last_saved[key] = board["ts"]
        self.boards[key] = board
        self.errors.pop(symbol, None)
        return board

    async def board(self, symbol: str, expiry: str | None) -> dict:
        # Unknown/stale expiry (e.g. one that has settled since the tab was opened) -> nearest live expiry
        if not expiry or expiry not in await self.expiries(symbol):
            expiry = await self.nearest_expiry(symbol)
        key = (symbol, expiry)
        lock = self.locks.setdefault(key, asyncio.Lock())
        async with lock:
            b = self.boards.get(key)
            max_age = 6
            if not b or time.time() - b["ts"] > max_age:
                try:
                    b = await self.refresh(symbol, expiry)
                except Exception as e:
                    if not b:
                        raise
                    # keep showing the last good board while Delta is rate-limiting / flaky
                    self.errors[symbol] = str(e)
                    log.warning("board %s %s refresh failed, serving cached: %s", symbol, expiry, e)
        out = self.enrich(b)
        out["stale"] = symbol in self.errors and time.time() - b["ts"] > max_age
        return out

    async def candles(self, symbol: str, interval: int) -> list[dict]:
        key = (symbol, interval)
        hit = self.candle_cache.get(key)
        if hit and time.time() - hit[0] < 4:
            return hit[1]
        # one in-flight fetch per (coin, interval); concurrent callers share it
        async with self.locks.setdefault(("candles", symbol, interval), asyncio.Lock()):
            hit = self.candle_cache.get(key)
            if hit and time.time() - hit[0] < 4:
                return hit[1]
            try:
                data = await self.client.intraday(symbol, interval)
            except Exception as e:
                if hit:  # serve last good candles rather than failing the chart
                    log.warning("candles %s %sm failed, serving cache: %s", symbol, interval, e)
                    return hit[1]
                raise
            self.candle_cache[key] = (time.time(), data)
            return data

    async def day_open(self, symbol: str) -> dict | None:
        """Gold's trading day opens at 6 pm New York time (04:30 IST in winter, 03:30 IST in summer: the zone database
        handles daylight saving). Returns the open price of that minute, or None for coins without a day-open rule."""
        if symbol != "XAUT" or not market_open(symbol):
            return None
        ny = ZoneInfo("America/New_York")
        now = datetime.now(ny)
        start = now.replace(hour=18, minute=0, second=0, microsecond=0)
        if start > now:
            start -= timedelta(days=1)
        ts = int(start.timestamp())
        key = ("dayopen", symbol, ts)
        hit = self.candle_cache.get(key)
        if hit:
            return hit[1]
        price = await self.client.candle_open(symbol, ts)
        if price is None:
            return None
        out = {"symbol": symbol, "price": price, "ts": ts, "label": "6 pm New York",
               "ist": datetime.fromtimestamp(ts, IST).strftime("%H:%M")}
        self.candle_cache[key] = (time.time(), out)
        return out

    # ---------- enrichment ----------
    def session_day(self, symbol: str, expiry: str, ts: float) -> str:
        today = datetime.fromtimestamp(ts, IST).date().isoformat()
        days = self.store.days(symbol, expiry)
        if today in days or not days:
            return today
        return days[-1]

    def _baseline(self, symbol, expiry, day, now_ts, ago):
        ts0, prev = self.store.strikes_at(symbol, expiry, day, now_ts - ago)
        if not prev:
            ts0, prev = self.store.strikes_at(symbol, expiry, day, first=True)
            if not prev or now_ts - ts0 < 60:
                return None, {}
        return ts0, prev

    def enrich(self, b: dict, day: str | None = None, replay: bool = False) -> dict:
        sym, exp, spot, now_ts = b["symbol"], b["expiry"], b["spot"], b["ts"]
        day = day or self.session_day(sym, exp, now_ts)
        out = dict(b)
        strikes = [dict(s) for s in b["strikes"]]

        windows = {}
        for label, ago in (("15m", 900), ("1h", 3600)):
            ts0, prev = self._baseline(sym, exp, day, now_ts, ago)
            windows[label] = ts0
            for s in strikes:
                p = prev.get(s["strike"])
                s[f"d{label}_call"] = s["call_gex"] - p[0] if p else None
                s[f"d{label}_put"] = s["put_gex"] - p[1] if p else None

        def best(cands, label):
            def key(s):
                return (s[f"d{label}_call"] or 0) + (s[f"d{label}_put"] or 0)
            c = [s for s in cands if s[f"d{label}_call"] is not None and key(s) > 0]
            if not c:
                return None
            top = max(c, key=key)
            return {"strike": top["strike"], "call": top[f"d{label}_call"], "put": top[f"d{label}_put"], "total": key(top)}

        builders = {}
        for label in ("15m", "1h"):
            builders[label] = {
                "top": best(strikes, label),
                "above": best([s for s in strikes if s["strike"] > spot], label),
                "below": best([s for s in strikes if s["strike"] < spot], label),
                "since": windows[label],
            }

        # Since-open change for the two named strikes
        _, opening = self.store.strikes_at(sym, exp, day, first=True)
        lv = {k: (dict(v) if isinstance(v, dict) else v) for k, v in b["levels"].items()}
        for name, side in (("call_resistance", 0), ("put_support", 1)):
            if lv.get(name):
                o = opening.get(lv[name]["strike"])
                lv[name]["open"] = o[side] if o else None

        # in replay, only what had happened by the replayed moment
        session = self.store.session(sym, exp, day, upto=now_ts if replay else None)
        spots = [x["spot"] for x in session] + [spot]
        lo, hi = min(spots), max(spots)
        named = []
        if lv.get("call_resistance"):
            named.append(("Call Resistance", lv["call_resistance"]["strike"]))
        if lv.get("put_support"):
            named.append(("Put Support", lv["put_support"]["strike"]))
        if lv.get("hvl"):
            named.append(("HVL", lv["hvl"]))
        ladder = sorted(
            [{"name": n, "level": v, "distance": round(v - spot, 2), "touched": lo <= v <= hi} for n, v in named],
            key=lambda x: -x["level"],
        )
        above = [x for x in ladder if x["level"] > spot]
        below = [x for x in ladder if x["level"] < spot]

        step = max(1, len(session) // 400)
        sampled = session[::step]
        if session and sampled[-1] is not session[-1]:
            sampled.append(session[-1])
        if not replay and (not sampled or sampled[-1]["ts"] < now_ts):
            # the stored session has one point a minute; end it on the live board so the lines move with every refresh
            t = b["totals"]
            sampled.append({"ts": now_ts, "spot": spot, "call_gex": t["call_gex"], "put_gex": t["put_gex"],
                            "net_gex": t["net_gex"], "hvl": b["levels"]["hvl"],
                            "cr": lv["call_resistance"]["strike"] if lv.get("call_resistance") else None,
                            "ps": lv["put_support"]["strike"] if lv.get("put_support") else None})
        out.update(
            strikes=strikes,
            levels=lv,
            ladder=ladder,
            room_to_run={
                "up": {"name": above[-1]["name"], "points": above[-1]["distance"]} if above else None,
                "down": {"name": below[0]["name"], "points": below[0]["distance"]} if below else None,
            },
            builders=builders,
            session=sampled,
            session_day=day,
            session_range=[lo, hi],
            mode="replay" if replay else self.mode,
            market_open=False if replay else market_open(sym),
            replay=replay,
            lot=1,
            step=self.steps.get(sym, 1.0),
        )
        return out

    # ---------- replay ----------
    def replay_board(self, symbol: str, expiry: str, day: str, ts: float | None = None) -> dict:
        """Rebuild the board as it stood at `ts` on `day` from stored snapshots."""
        snap = self.store.snapshot(symbol, expiry, day, ts if ts is not None else 1e12)
        if not snap:
            raise KeyError(f"No recorded data for {symbol} {expiry} on {day}")
        spot = snap["spot"]
        scale = spot * spot * 0.01
        _, opening = self.store.strikes_at(symbol, expiry, day, first=True)
        open_oi = self._open_oi(symbol, expiry, day)
        strikes = []
        for k in snap["strikes"]:
            c, p, c_oi, p_oi = k["call_gex"] or 0, k["put_gex"] or 0, k["call_oi"] or 0, k["put_oi"] or 0
            o = open_oi.get(k["strike"])
            strikes.append({
                "strike": k["strike"], "call_gex": c, "put_gex": p, "net": c - p,
                "share_net": (c - p) / scale if scale else 0,
                "call_gamma": c / (c_oi * scale) if c_oi and scale else 0,
                "put_gamma": p / (p_oi * scale) if p_oi and scale else 0,
                "call_oi": c_oi, "put_oi": p_oi,
                # change vs the first snapshot of the session (prev-day OI isn't stored)
                "call_oi_chg": c_oi - o[0] if o else 0,
                "put_oi_chg": p_oi - o[1] if o else 0,
                "call_iv": None, "put_iv": None, "call_ltp": None, "put_ltp": None,
            })
        by = {s["strike"]: s for s in strikes}
        cr, ps, hvl = by.get(snap["cr"]), by.get(snap["ps"]), snap["hvl"]
        if hvl is not None:
            regime = "positive" if spot >= hvl else "negative"
        else:
            regime = "positive" if snap["net_gex"] >= 0 else "negative"
        at = datetime.fromtimestamp(snap["ts"], IST)
        b = {
            "symbol": symbol, "expiry": expiry, "spot": spot, "ts": snap["ts"],
            "dte_hours": round(years_to_expiry(self.settles.get((symbol, expiry)) or default_settle(symbol, expiry), at) * 365 * 24, 2),
            "strikes": strikes,
            "levels": {
                "call_resistance": {"strike": cr["strike"], "gex": cr["call_gex"]} if cr else None,
                "put_support": {"strike": ps["strike"], "gex": ps["put_gex"]} if ps else None,
                "hvl": hvl,
            },
            "totals": {
                "call_gex": snap["call_gex"], "put_gex": snap["put_gex"], "net_gex": snap["net_gex"],
                "otm_call_gex": sum(s["call_gex"] for s in strikes if s["strike"] > spot),
                "otm_put_gex": sum(s["put_gex"] for s in strikes if s["strike"] < spot),
                "regime": regime,
            },
            "profile": [],
        }
        out = self.enrich(b, day=day, replay=True)
        out["src"] = snap["src"]
        return out

    def _open_oi(self, symbol, expiry, day) -> dict[float, tuple[float, float]]:
        key = ("open_oi", symbol, expiry, day)
        hit = self.candle_cache.get(key)
        if hit:
            return hit[1]
        snap = self.store.snapshot(symbol, expiry, day, 0)
        oi = {k["strike"]: (k["call_oi"] or 0, k["put_oi"] or 0) for k in (snap or {}).get("strikes", [])}
        if day != datetime.now(IST).date().isoformat():
            self.candle_cache[key] = (time.time(), oi)  # past sessions never change
        return oi

    async def day_candles(self, symbol: str, interval: int, day: str) -> list[dict]:
        """Candles for one past session (cached for good once the day is over)."""
        key = (symbol, interval, day)
        hit = self.candle_cache.get(key)
        today = datetime.now(IST).date().isoformat()
        if hit and (day < today or time.time() - hit[0] < 4):
            return hit[1]
        async with self.locks.setdefault(("dcandles",) + key, asyncio.Lock()):
            hit = self.candle_cache.get(key)
            if hit and (day < today or time.time() - hit[0] < 4):
                return hit[1]
            data = await self.client.intraday(symbol, interval, day=day, tz=IST)
            self.candle_cache[key] = (time.time(), data)
            return data

    # ---------- background poller ----------
    async def run(self):
        last_prune = 0.0
        while True:
            try:
                assets = await self.client.assets()
                wanted = self.settings["poll_symbols"] or sorted(assets)
                for sym in wanted:
                    if sym not in assets or not market_open(sym):
                        continue
                    try:
                        for exp in (await self.expiries(sym))[: int(self.settings["poll_expiries"])]:
                            async with self.locks.setdefault((sym, exp), asyncio.Lock()):
                                await self.refresh(sym, exp)
                    except Exception as e:  # keep polling the other coins
                        self.errors[sym] = str(e)
                        log.warning("poll %s failed: %s", sym, e)
                self.last_poll = time.time()
                try:
                    await check_open_alerts(self)
                except Exception as e:  # noqa: BLE001 - alerts must never stop the recorder
                    log.warning("open alerts: %s", e)
                if time.time() - last_prune > 86400:
                    await asyncio.to_thread(self.store.prune, KEEP_DAYS)
                    last_prune = time.time()
                await asyncio.sleep(10)
            except asyncio.CancelledError:
                raise
            except Exception as e:
                self.errors["poller"] = str(e)
                log.warning("poller: %s", e)
                await asyncio.sleep(10)
