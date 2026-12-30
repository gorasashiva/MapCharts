"""Delta Exchange India public market data: the option chain of every underlying that lists options.

No account or API key. /v2/tickers returns option contracts with open interest, mark IV and exchange-published
gamma. A live board asks only for its own coin and expiry (~50-150 KB); the full list of every contract (~1.2 MB,
~50k JSON objects) is fetched only every INDEX_TTL to know which coins / expiries / strikes exist. Parsing the full
list every few seconds made the process grow ~3 MB/min until it was OOM-killed.
"""
from __future__ import annotations

import asyncio
import re
import time
from datetime import date, datetime, timedelta, timezone

import httpx

BASE_URL = "https://api.india.delta.exchange"
TICKER_TTL = 3.0  # seconds a (coin, expiry) chain is reused
INDEX_TTL = 300.0  # seconds the coin / expiry / strike index is reused
PRODUCT_TTL = 3600.0
OPTION_RE = re.compile(r"^([CP])-([A-Z0-9]+)-(\d+(?:\.\d+)?)-(\d{2})(\d{2})(\d{2})$")
DEFAULT_SETTLE_HOUR_UTC = {"XAUT": 16}  # Delta settles BTC/ETH at 12:00 UTC and Tether Gold at 16:00 UTC
RESOLUTION = {1: "1m", 3: "3m", 5: "5m", 15: "15m", 30: "30m", 60: "1h"}
MAX_CANDLES = 1900  # Delta returns at most 2000 candles per request


class DataError(Exception):
    def __init__(self, msg: str, rate_limited: bool = False):
        super().__init__(msg)
        self.rate_limited = rate_limited


def _f(v) -> float:
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0.0


class DeltaClient:
    mode = "live"

    def __init__(self):
        self._http = httpx.AsyncClient(base_url=BASE_URL, timeout=20, headers={"User-Agent": "gex-board"})
        self._lock = asyncio.Lock()
        self._chain: dict | None = None  # index: {base: {"spot": float, "expiries": {iso: set(strikes)}}}
        self._chain_at = 0.0
        self._chains: dict[tuple[str, str], tuple[float, float, list[dict]]] = {}  # (base, iso) -> (at, spot, rows)
        self._chain_locks: dict[tuple[str, str], asyncio.Lock] = {}
        self._settle: dict[str, datetime] = {}  # "BTC|2026-12-08" -> settlement instant (UTC)
        self._settle_at = 0.0

    async def close(self):
        await self._http.aclose()

    async def _get(self, path: str, params: dict):
        for attempt in range(3):
            try:
                r = await self._http.get(path, params=params)
            except httpx.TransportError as e:
                if attempt < 2:
                    await asyncio.sleep(1.0 + attempt)
                    continue
                raise DataError(f"{path} network error: {e}") from e
            if (r.status_code == 429 or r.status_code >= 500) and attempt < 2:
                await asyncio.sleep(1.5 * (attempt + 1))
                continue
            if r.status_code != 200:
                raise DataError(f"{path} HTTP {r.status_code}: {r.text[:200]}", r.status_code == 429)
            body = r.json()
            if body.get("success") is False:
                raise DataError(f"{path}: {str(body.get('error'))[:200]}")
            return body.get("result")

    # ---- chains ----
    async def _load(self) -> dict:
        """{base: {"spot": float, "expiries": {iso: set(strikes)}}} for every underlying (refreshed every INDEX_TTL)."""
        async with self._lock:
            if self._chain is not None and time.monotonic() - self._chain_at < INDEX_TTL:
                return self._chain
            rows = await self._get("/v2/tickers", {"contract_types": "call_options,put_options"})
            out: dict = {}
            for t in rows or []:
                m = OPTION_RE.match(t.get("symbol", ""))
                if not m:
                    continue
                cp, base, strike, dd, mm, yy = m.groups()
                iso = date(2000 + int(yy), int(mm), int(dd)).isoformat()
                a = out.setdefault(base, {"spot": 0.0, "expiries": {}})
                spot = _f((t.get("greeks") or {}).get("spot")) or _f(t.get("spot_price"))
                if spot > 0:
                    a["spot"] = spot
                a["expiries"].setdefault(iso, set()).add(float(strike))
            del rows
            self._chain, self._chain_at = out, time.monotonic()
            return out

    async def assets(self) -> dict[str, dict]:
        """{base: {"spot", "step", "expiries": n}} for the underlyings that currently list options."""
        out = {}
        for base, a in (await self._load()).items():
            strikes = sorted({k for ex in a["expiries"].values() for k in ex})
            gaps = sorted({round(b - c, 8) for c, b in zip(strikes, strikes[1:]) if b > c})
            out[base] = {"spot": a["spot"], "step": gaps[0] if gaps else 1.0, "expiries": len(a["expiries"])}
        return out

    async def expiries(self, base: str) -> list[str]:
        a = (await self._load()).get(base)
        if not a:
            raise KeyError(f"{base} has no listed options")
        today = datetime.now(timezone.utc).date().isoformat()
        return sorted(e for e in a["expiries"] if e >= today)

    @staticmethod
    def _side(t: dict | None, spot: float) -> dict:
        t = t or {}
        q = t.get("quotes") or {}
        oi = _f(t.get("oi"))  # underlying units (contracts x contract value)
        change_6h = _f(t.get("oi_change_usd_6h")) / spot if spot > 0 else 0.0
        return {
            "oi": oi,
            "prev_oi": max(0.0, oi - change_6h),
            "iv": (_f(t.get("mark_vol")) or _f(q.get("mark_iv"))) * 100,
            "gamma": _f((t.get("greeks") or {}).get("gamma")),
            "ltp": _f(t.get("mark_price")),
            "volume": _f(t.get("volume")),
        }

    async def option_chain(self, base: str, expiry: str) -> tuple[float, list[dict]]:
        """One coin's chain for one expiry, straight from /v2/tickers filtered to it (cached TICKER_TTL)."""
        key = (base, expiry)
        hit = self._chains.get(key)
        if hit and time.monotonic() - hit[0] < TICKER_TTL:
            return hit[1], hit[2]
        async with self._chain_locks.setdefault(key, asyncio.Lock()):
            hit = self._chains.get(key)
            if hit and time.monotonic() - hit[0] < TICKER_TTL:
                return hit[1], hit[2]
            d = date.fromisoformat(expiry)
            tickers = await self._get("/v2/tickers", {
                "contract_types": "call_options,put_options",
                "underlying_asset_symbols": base,
                "expiry_date": d.strftime("%d-%m-%Y"),
            })
            spot = 0.0
            by_strike: dict[float, dict] = {}
            for t in tickers or []:
                m = OPTION_RE.match(t.get("symbol", ""))
                if not m or m.group(2) != base:
                    continue
                if date(2000 + int(m.group(6)), int(m.group(5)), int(m.group(4))) != d:
                    continue
                s = _f((t.get("greeks") or {}).get("spot")) or _f(t.get("spot_price"))
                if s > 0:
                    spot = s
                by_strike.setdefault(float(m.group(3)), {})["ce" if m.group(1) == "C" else "pe"] = t
            if not by_strike:
                raise KeyError(f"No {base} options expiring {expiry}")
            if spot <= 0:
                spot = ((self._chain or {}).get(base) or {}).get("spot", 0.0)
            rows = [{"strike": k, "ce": self._side(v.get("ce"), spot), "pe": self._side(v.get("pe"), spot)}
                    for k, v in sorted(by_strike.items())]
            del tickers, by_strike
            self._chains[key] = (time.monotonic(), spot, rows)
            # drop chains of expiries nobody asked for in a while (settled ones)
            for k in [k for k, v in self._chains.items() if time.monotonic() - v[0] > 3600]:
                self._chains.pop(k, None)
                self._chain_locks.pop(k, None)
            return spot, rows

    # ---- settlement ----
    async def settlement(self, base: str, expiry: str) -> datetime:
        """The exact instant the expiry settles (UTC), from Delta's product list; a per-coin default if unavailable."""
        if time.monotonic() - self._settle_at > PRODUCT_TTL:
            try:
                rows = await self._get("/v2/products", {"contract_types": "call_options", "states": "live", "page_size": 3000})
                self._settle = {}
                for p in rows or []:
                    m = OPTION_RE.match(p.get("symbol", ""))
                    if m and p.get("settlement_time"):
                        iso = date(2000 + int(m.group(6)), int(m.group(5)), int(m.group(4))).isoformat()
                        self._settle[f"{m.group(2)}|{iso}"] = datetime.fromisoformat(p["settlement_time"].replace("Z", "+00:00"))
            except DataError:
                pass
            self._settle_at = time.monotonic()
        hit = self._settle.get(f"{base}|{expiry}")
        if hit:
            return hit
        d = date.fromisoformat(expiry)
        return datetime(d.year, d.month, d.day, DEFAULT_SETTLE_HOUR_UTC.get(base, 12), tzinfo=timezone.utc)

    # ---- candles ----
    async def intraday(self, base: str, interval: int, days: int = 3, day: str | None = None, tz: timezone = timezone.utc) -> list[dict]:
        """Candles of the coin's perpetual (BTCUSD, ETHUSD, XAUTUSD ...), oldest first."""
        res = RESOLUTION.get(interval)
        if not res:
            raise DataError(f"unsupported candle interval {interval}")
        now = int(time.time())
        if day:
            start = int(datetime.fromisoformat(day).replace(tzinfo=tz).timestamp())
            end = min(start + 86400, now)
        else:
            end = now
            start = end - min(days * 86400, MAX_CANDLES * interval * 60)
        rows = await self._get("/v2/history/candles", {"resolution": res, "symbol": f"{base}USD", "start": start, "end": end})
        out = [{"time": int(r["time"]), "open": r["open"], "high": r["high"], "low": r["low"], "close": r["close"]} for r in rows or []]
        out.sort(key=lambda c: c["time"])
        return out

    async def candle_open(self, base: str, ts: int) -> float | None:
        """Open price of the first 1-minute candle at or after `ts` (epoch seconds), None if there is none yet."""
        rows = await self._get("/v2/history/candles", {"resolution": "1m", "symbol": f"{base}USD", "start": ts, "end": ts + 900})
        rows = sorted(rows or [], key=lambda r: r["time"])
        return float(rows[0]["open"]) if rows else None
