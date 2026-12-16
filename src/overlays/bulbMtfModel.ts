// Bulb MTF alert — the Bulb & Arrow top-down setup studied in research/bulb-mtf-study.ts.
// Pure OHLC math, no drawing (view: examples/basic/bulbMtf.ts).
//
// Step 1 "aligned bulb": at a 1H close the latest bulb (RSI 7 swing marker) AND the latest triangle
//   (RSI 15 swing marker) sit on the current candle, same side, on the base TF (1H) and on both higher
//   TFs (2H and 4H by default; read from their still-forming candle, as the live chart shows it).
//   Top (red) = short idea, bottom (green) = long idea. One setup per 1H bulb swing.
// Step 2 "arrow confirmed": within `confirmBars` 1H candles after the setup, a same-side 1H RSI(14) × SMA(14)
//   cross arrow (sell arrow after a top, buy arrow after a bottom). Entry at that candle's close.
//   Cancelled if a new 1H bulb is created first.
// Exit: close of the 1H candle where the next 1H bulb is created. Stop = swing extreme from the setup candle
//   to the entry candle; it only closes the trade when `stopExits` is on (study: exits at the next bulb were
//   better; with the stop it was about breakeven).
// Weekend (Fri 17:00 → Sun 18:00 New York) bars are dropped before anything is computed.
// Only completed 1H candles are used (the forming hour is dropped), so nothing here repaints.
//
// Study (gold, Dec 2025 – Dec 2026, 4 bps): ~2 trades a month; avg +$2 (Binance), +$14 (XAUT), +$16 (PAXG)
// per trade with no stop; small samples, not a proven edge.

import { rsi } from './bulbArrowModel'
import { isWeekend } from './smcTopDownModel'

export interface BulbMtfBar {
  time: number
  open: number
  high: number
  low: number
  close: number
}

export interface BulbMtfOptions {
  /** Base timeframe in minutes (alerts fire on its close). */
  baseMin: number
  /** Higher timeframes in minutes; 0 (or ≤ base) disables one. */
  htf1Min: number
  htf2Min: number
  bulbLen: number
  triLen: number
  overbought: number
  oversold: number
  crossLen: number
  crossSma: number
  /** Base candles after the setup in which the arrow must appear (setup candle itself excluded). */
  confirmBars: number
  stopExits: boolean
  excludeWeekend: boolean
}

export const BULB_MTF_DEFAULTS: BulbMtfOptions = {
  baseMin: 60,
  htf1Min: 240,
  htf2Min: 120,
  bulbLen: 7,
  triLen: 15,
  overbought: 65,
  oversold: 35,
  crossLen: 14,
  crossSma: 14,
  confirmBars: 3,
  stopExits: false,
  excludeWeekend: true,
}

/** 1 = top / red (overbought swing), −1 = bottom / green, 0 = none. */
export type Side = 1 | -1 | 0

export type SetupStatus = 'confirmed' | 'expired' | 'cancelled' | 'busy' | 'waiting'

export interface BulbMtfSetup {
  /** Close time of the base candle (ms) — when the alert fires. */
  time: number
  /** Open time of the base candle. */
  barTime: number
  /** 1 = top bulb (short idea), −1 = bottom bulb (long idea). */
  dir: 1 | -1
  price: number
  /** confirmed: arrow came; expired: no arrow in time; cancelled: new 1H bulb first; busy: a trade was open; waiting: window still open. */
  status: SetupStatus
}

export interface BulbMtfTrade {
  setupTime: number
  /** Trade side: 1 long, −1 short. */
  side: 1 | -1
  /** Close time of the arrow candle. */
  entryTime: number
  entryBarTime: number
  entry: number
  stop: number
  exitTime: number | null
  exitBarTime: number | null
  exitPrice: number | null
  exitReason: 'Next 1H bulb' | 'Stop' | null
}

export interface BulbMtfTfState {
  label: string
  minutes: number
  /** RSI state machine side for the bulb (RSI 7) and triangle (RSI 15). */
  bulb: Side
  tri: Side
  /** Bulb and triangle both on the current (forming, for HTFs) candle, same side. */
  onCandle: Side
  rsi: number
  bars: number
}

export interface BulbMtfResult {
  /** Completed base candles used. */
  hours: BulbMtfBar[]
  setups: BulbMtfSetup[]
  trades: BulbMtfTrade[]
  /** Highest TF first, base last — as of the last completed base candle. */
  state: BulbMtfTfState[]
  /** Too little higher-timeframe history for the RSI to be meaningful. */
  shortHistory: boolean
}

// ---- incremental Pine ta.rsi + Oikio swing machine (same rules as bulbArrowModel.swings) ----
interface Marker {
  dir: 1 | -1
  idx: number
  created: number
}
interface Machine {
  len: number
  c: number
  up: number
  dn: number
  prev: number
  r: number
  state: number
  hh: number
  ll: number
  hi: Marker | null
  lo: Marker | null
  last: Marker | null
}

const newMachine = (len: number): Machine => ({ len, c: -1, up: 0, dn: 0, prev: NaN, r: NaN, state: 0, hh: NaN, ll: NaN, hi: null, lo: null, last: null })

function cloneMachine(m: Machine): Machine {
  const c: Machine = { ...m, hi: m.hi && { ...m.hi }, lo: m.lo && { ...m.lo }, last: null }
  c.last = m.last === m.hi ? c.hi : m.last === m.lo ? c.lo : null
  return c
}

function step(m: Machine, b: BulbMtfBar, i: number, ob: number, os: number): void {
  m.c++
  if (m.c === 0) {
    m.hh = b.low // Pine: var hh = low, var ll = high on the first bar
    m.ll = b.high
  } else {
    const ch = b.close - m.prev
    const g = Math.max(ch, 0)
    const l = Math.max(-ch, 0)
    if (m.c <= m.len) {
      m.up += g
      m.dn += l
      if (m.c === m.len) {
        m.up /= m.len
        m.dn /= m.len
      }
    } else {
      m.up = (m.up * (m.len - 1) + g) / m.len
      m.dn = (m.dn * (m.len - 1) + l) / m.len
    }
    if (m.c >= m.len) m.r = m.dn === 0 ? 100 : m.up === 0 ? 0 : 100 - 100 / (1 + m.up / m.dn)
  }
  m.prev = b.close
  const isOb = m.r >= ob
  const isOs = m.r <= os
  if (m.state === 2 && isOb) {
    m.hh = b.high
    m.hi = { dir: 1, idx: i, created: i }
    m.last = m.hi
  }
  if (m.state === 1 && isOs) {
    m.ll = b.low
    m.lo = { dir: -1, idx: i, created: i }
    m.last = m.lo
  }
  if (isOb) {
    if (b.high >= m.hh) {
      m.hh = b.high
      if (m.hi) m.hi.idx = i
    }
    m.state = 1
  }
  if (isOs) {
    if (b.low <= m.ll) {
      m.ll = b.low
      if (m.lo) m.lo.idx = i
    }
    m.state = 2
  }
  if (m.state === 1 && m.hh <= b.high) {
    m.hh = b.high
    if (m.hi) m.hi.idx = i
  }
  if (m.state === 2 && m.ll >= b.low) {
    m.ll = b.low
    if (m.lo) m.lo.idx = i
  }
}

function onCandle(bulb: Machine, tri: Machine, i: number): Side {
  const a = bulb.last
  const b = tri.last
  if (!a || !b || a.idx !== i || b.idx !== i || a.dir !== b.dir) return 0
  return a.dir
}

const sideOf = (m: Machine): Side => (m.state === 1 ? 1 : m.state === 2 ? -1 : 0)

/** Resample to `min`-minute buckets (UTC-aligned), dropping weekend bars first when asked. */
export function resampleBulbBars(bars: BulbMtfBar[], min: number, excludeWeekend: boolean): BulbMtfBar[] {
  const ms = min * 60_000
  const out: BulbMtfBar[] = []
  for (const b of bars) {
    if (excludeWeekend && isWeekend(b.time, 0)) continue
    const t = Math.floor(b.time / ms) * ms
    const last = out[out.length - 1]
    if (last && last.time === t) {
      last.high = Math.max(last.high, b.high)
      last.low = Math.min(last.low, b.low)
      last.close = b.close
    } else out.push({ time: t, open: b.open, high: b.high, low: b.low, close: b.close })
  }
  return out
}

/** RSI(len) × SMA(smaLen) cross arrows: 1 buy, −1 sell, 0 none. */
export function crossArrows(bars: BulbMtfBar[], len: number, smaLen: number): Int8Array {
  const r = rsi(
    bars.map((b) => b.close),
    len,
  )
  const s = new Float64Array(bars.length).fill(NaN)
  let sum = 0
  let cnt = 0
  for (let i = 0; i < r.length; i++) {
    if (Number.isNaN(r[i])) continue
    sum += r[i]
    cnt++
    if (cnt > smaLen) sum -= r[i - smaLen]
    if (cnt >= smaLen) s[i] = sum / smaLen
  }
  const out = new Int8Array(bars.length)
  for (let i = 1; i < bars.length; i++) {
    if (Number.isNaN(r[i]) || Number.isNaN(s[i]) || Number.isNaN(r[i - 1]) || Number.isNaN(s[i - 1])) continue
    if (r[i] > s[i] && r[i - 1] <= s[i - 1]) out[i] = 1
    else if (r[i] < s[i] && r[i - 1] >= s[i - 1]) out[i] = -1
  }
  return out
}

const tfLabel = (min: number): string => (min % 1440 === 0 ? `${min / 1440}D` : min % 60 === 0 ? `${min / 60}H` : `${min}m`)

/**
 * @param bars        chart candles (any timeframe ≤ baseMin), oldest first.
 * @param opts        overrides of BULB_MTF_DEFAULTS.
 * @param formingLast the last base candle is still forming (live chart) and is ignored.
 */
export function computeBulbMtf(bars: BulbMtfBar[], opts: Partial<BulbMtfOptions> = {}, formingLast = true): BulbMtfResult {
  const o = { ...BULB_MTF_DEFAULTS, ...opts }
  const baseMs = o.baseMin * 60_000
  let hours = resampleBulbBars(bars, o.baseMin, o.excludeWeekend)
  if (formingLast) hours = hours.slice(0, -1)
  const { overbought: OB, oversold: OS } = o
  const n = hours.length
  const b1 = newMachine(o.bulbLen)
  const t1 = newMachine(o.triLen)
  const htfs = [...new Set([o.htf1Min, o.htf2Min])]
    .filter((m) => m > o.baseMin)
    .map((min) => ({ min, b: newMachine(o.bulbLen), t: newMachine(o.triLen), idx: -1, key: NaN, part: null as BulbMtfBar | null, lastB: null as Machine | null, lastT: null as Machine | null }))
  const align = new Int8Array(n) // side aligned on every TF at each base close
  const newBulb = new Uint8Array(n) // a new base bulb was created on this candle
  let prevCreated = -1
  for (let k = 0; k < n; k++) {
    const bar = hours[k]
    step(b1, bar, k, OB, OS)
    step(t1, bar, k, OB, OS)
    const created = b1.last ? b1.last.created : -1
    if (created === k && created !== prevCreated) newBulb[k] = 1
    prevCreated = created
    let side: Side = onCandle(b1, t1, k)
    for (const x of htfs) {
      const key = Math.floor(bar.time / (x.min * 60_000))
      if (key !== x.key) {
        if (x.part) {
          // the previous HTF candle is complete — commit it
          step(x.b, x.part, x.idx, OB, OS)
          step(x.t, x.part, x.idx, OB, OS)
        }
        x.key = key
        x.idx++
        x.part = { ...bar }
      } else {
        const p = x.part!
        p.high = Math.max(p.high, bar.high)
        p.low = Math.min(p.low, bar.low)
        p.close = bar.close
      }
      // evaluate the forming HTF candle as if it closed now
      const bb = cloneMachine(x.b)
      const tt = cloneMachine(x.t)
      step(bb, x.part!, x.idx, OB, OS)
      step(tt, x.part!, x.idx, OB, OS)
      x.lastB = bb
      x.lastT = tt
      if (onCandle(bb, tt, x.idx) !== side) side = 0
    }
    align[k] = side
  }

  const arrows = crossArrows(hours, o.crossLen, o.crossSma)
  const closeT = (k: number): number => hours[k].time + baseMs
  const setups: BulbMtfSetup[] = []
  const trades: BulbMtfTrade[] = []
  let lastSwing = -1
  let swing = -1
  let busyUntil = -1 // one trade at a time: index of the open trade's exit candle
  const warm = Math.max(o.triLen, o.crossLen + o.crossSma) + 2
  for (let k = 0; k < n; k++) {
    if (newBulb[k]) swing = k
    const d = align[k] as Side
    if (!d || k < warm || align[k - 1] === d) continue
    if (swing === lastSwing) continue // one setup per base bulb swing
    lastSwing = swing
    const setup: BulbMtfSetup = { time: closeT(k), barTime: hours[k].time, dir: d, price: d > 0 ? hours[k].high : hours[k].low, status: 'waiting' }
    setups.push(setup)
    if (k < busyUntil) {
      setup.status = 'busy'
      continue
    }
    const side = -d as 1 | -1
    let e = -1
    let j = k + 1
    for (; j <= k + o.confirmBars && j < n; j++) {
      if (newBulb[j]) {
        setup.status = 'cancelled'
        break
      }
      if (arrows[j] === side) {
        e = j
        break
      }
    }
    if (e < 0) {
      if (setup.status === 'waiting' && j > k + o.confirmBars) setup.status = 'expired'
      continue
    }
    setup.status = 'confirmed'
    const entry = hours[e].close
    let ext = side < 0 ? -Infinity : Infinity
    for (let m = k; m <= e; m++) ext = side < 0 ? Math.max(ext, hours[m].high) : Math.min(ext, hours[m].low)
    const trade: BulbMtfTrade = { setupTime: setup.time, side, entryTime: closeT(e), entryBarTime: hours[e].time, entry, stop: ext, exitTime: null, exitBarTime: null, exitPrice: null, exitReason: null }
    trades.push(trade)
    let x = e + 1
    for (; x < n; x++) {
      const b = hours[x]
      if (o.stopExits && (side > 0 ? b.low <= ext : b.high >= ext)) {
        trade.exitPrice = ext
        trade.exitReason = 'Stop'
        trade.exitTime = b.time
        break
      }
      if (newBulb[x]) {
        trade.exitPrice = b.close
        trade.exitReason = 'Next 1H bulb'
        trade.exitTime = closeT(x)
        break
      }
    }
    if (x < n) {
      trade.exitBarTime = hours[x].time
      busyUntil = x
    } else busyUntil = Infinity
  }

  const state: BulbMtfTfState[] = []
  const row = (min: number, b: Machine, t: Machine, idx: number): BulbMtfTfState => ({ label: tfLabel(min), minutes: min, bulb: sideOf(b), tri: sideOf(t), onCandle: onCandle(b, t, idx), rsi: b.r, bars: idx + 1 })
  for (const x of [...htfs].sort((a, b) => b.min - a.min)) if (x.lastB && x.lastT) state.push(row(x.min, x.lastB, x.lastT, x.idx))
  if (n) state.push(row(o.baseMin, b1, t1, n - 1))
  const shortHistory = n < o.triLen * 3 || htfs.some((x) => x.idx + 1 < o.triLen * 3)
  return { hours, setups, trades, state, shortHistory }
}
