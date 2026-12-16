/**
 * SMC Top-Down — textbook market structure with a higher-timeframe bias.
 *
 * Structure (two depths, both from confirmed pivots, judged on the candle close):
 *   - swing structure: pivots with `swingLen` bars each side;
 *   - internal structure: pivots with `internalLen` bars each side.
 *   BOS   = a close beyond the last swing in the direction of the current structure trend.
 *   CHoCH = a close beyond the last swing against the current trend (the trend flips).
 *   Sweep = a wick beyond a swing / equal-high-low pool that closes back inside (liquidity grab).
 *   EQH / EQL = two internal pivots within `eqAtr` × ATR of each other; the pool is "taken" once
 *   price trades through it.
 *   FVG = 3-candle gap (low[i] > high[i-2] bullish, high[i] < low[i-2] bearish). With `fvg3c` only
 *   gaps whose three candles all close in the gap direction count. A gap is mitigated once price
 *   trades to its far edge.
 *
 * Top-down: the chart candles are resampled to two higher timeframes; each runs the swing
 * structure engine. The bias of an HTF is the structure trend of its last completed bar (no
 * look-ahead). The HTF dealing range (last confirmed HTF swing high / low) gives premium /
 * discount.
 *
 * Defaults = the variant that held up on gold (research/smc-topdown-study.ts, Dec 2025 – Dec 2026, Binance
 * XAUUSDT + Delta XAUT / PAXG, 15m chart): 4H and 1H swing bias agree → internal CHoCH / BOS in that
 * direction → market entry, stop beyond the 12-bar extreme, 3R. The textbook sweep + FVG-retrace entry
 * is available but tested worse.
 *
 * Setup (textbook): with the HTF bias, liquidity on the other side is swept → an internal
 * CHoCH / BOS in the bias direction within `sweepWindow` bars (displacement) → the first FVG of
 * that displacement → limit at the FVG (edge / CE) → stop beyond the sweep extreme → target the
 * nearest opposing liquidity with at least `minRR`, else `targetR`.
 *
 * Weekends: bars from Friday 17:00 to Sunday 18:00 New York (or Saturday / Sunday UTC) are ignored by
 * every part of the engine and get no setups.
 *
 * Pure — no DOM / engine. Everything at bar i uses bars <= i only.
 */

import { nyOffsetMinutes } from './nyClock'

export interface SmcBar {
  time: number
  open: number
  high: number
  low: number
  close: number
}

export interface SmcOptions {
  swingLen: number
  internalLen: number
  atrLen: number
  /** Equal highs / lows tolerance in ATR. */
  eqAtr: number
  /** Only 3-same-colour-candle FVGs. */
  fvg3c: boolean
  /** Minimum FVG size in ATR. */
  fvgMinAtr: number
  /** Pivot bars each side on the higher timeframes (0 = same as swingLen). */
  htfSwingLen: number
  /** HTF timeframes in minutes (0 = off). htf1 is the higher one. */
  htf1Min: number
  htf2Min: number
  /** 0 = no bias filter, 1 = htf1 only, 2 = htf1 and htf2 must agree. */
  biasMode: number
  /** Longs only in the HTF discount (below 50 % of the dealing range), shorts only in premium. */
  premiumDiscount: boolean
  /** Bars after a sweep in which the structure break must come. */
  sweepWindow: number
  /** Require a liquidity sweep before the break. */
  requireSweep: boolean
  /** Which break confirms: 0 = internal CHoCH only, 1 = internal CHoCH or BOS. */
  breakMode: number
  /** Entry: 0 = FVG near edge, 1 = FVG CE (midpoint), 2 = market at the break (no FVG needed). */
  entryMode: number
  /** Bars a limit order lives after it is armed. */
  expiry: number
  /** Stop buffer beyond the sweep extreme, in ATR. */
  stopBufAtr: number
  /** Target: 0 = nearest opposing liquidity with >= minRR (falls back to targetR), 1 = fixed targetR. */
  targetMode: number
  minRR: number
  targetR: number
  /** Session for new setups (New York time): 0 = all, 1 = London + NY killzones (02–05, 07–11). */
  session: number
  /** Weekend: 0 = Fri 17:00 – Sun 18:00 New York, 1 = Saturday / Sunday UTC, 2 = keep weekends. */
  weekend: number
}

export const SMC_DEFAULTS: SmcOptions = {
  swingLen: 10,
  internalLen: 3,
  atrLen: 14,
  eqAtr: 0.1,
  fvg3c: true,
  fvgMinAtr: 0,
  htfSwingLen: 10,
  htf1Min: 240,
  htf2Min: 60,
  biasMode: 2,
  premiumDiscount: false,
  sweepWindow: 12,
  requireSweep: false,
  breakMode: 1,
  entryMode: 2,
  expiry: 24,
  stopBufAtr: 0,
  targetMode: 1,
  minRR: 2,
  targetR: 3,
  session: 0,
  weekend: 0,
}

export type SmcLabel = 'HH' | 'LH' | 'HL' | 'LL' | 'H' | 'L'

export interface SmcSwing {
  idx: number
  confirmIdx: number
  price: number
  high: boolean
  label: SmcLabel
}

export interface SmcBreak {
  kind: 'BOS' | 'CHoCH'
  internal: boolean
  dir: 1 | -1
  idx: number
  fromIdx: number
  level: number
}

export interface SmcSweep {
  /** +1 = sell-side liquidity taken (lows swept, bullish), -1 = buy-side taken. */
  dir: 1 | -1
  idx: number
  fromIdx: number
  level: number
  /** Wick extreme of the sweep bar. */
  extreme: number
  source: 'swing' | 'internal' | 'eq'
}

export interface SmcEqPool {
  high: boolean
  idx1: number
  idx2: number
  /** Bar on which the pool became known (second pivot confirmed). */
  confirmIdx: number
  level: number
  /** Bar that traded through the pool (null = still open). */
  takenIdx: number | null
}

export interface SmcFvg {
  dir: 1 | -1
  /** Third candle of the gap. */
  idx: number
  top: number
  bottom: number
  mitigatedIdx: number | null
}

export interface SmcHtf {
  tfMin: number
  /** Per chart bar: bias from the last completed HTF bar (+1 / -1 / 0). */
  bias: Int8Array
  /** Per chart bar: current HTF dealing range (NaN until known). */
  rangeHigh: Float64Array
  rangeLow: Float64Array
  /** HTF swings mapped to chart bars (idx = chart bar of the extreme, confirmIdx = chart bar it became known). */
  swings: SmcSwing[]
  breaks: SmcBreak[]
}

export interface SmcTrade {
  dir: 1 | -1
  sweepIdx: number
  breakIdx: number
  /** -1 for market entries. */
  fvgIdx: number
  entryIdx: number
  entryTime: number
  entry: number
  stop: number
  target: number
  exitIdx: number | null
  exitTime: number | null
  exitPrice: number | null
  exitReason: 'TP' | 'SL' | null
  r: number | null
  /** Planned reward / risk. */
  rr: number
}

export interface SmcResult {
  swings: SmcSwing[]
  internalSwings: SmcSwing[]
  breaks: SmcBreak[]
  sweeps: SmcSweep[]
  eqPools: SmcEqPool[]
  fvgs: SmcFvg[]
  htf: SmcHtf[]
  trend: Int8Array
  internalTrend: Int8Array
  trades: SmcTrade[]
  /** Per bar: excluded as weekend. */
  weekend: Uint8Array
  atr: Float64Array
}

const MIN = 60_000

function nyWeekdayMinute(t: number): { wd: number; m: number } {
  const d = new Date(t + nyOffsetMinutes(t) * MIN)
  return { wd: d.getUTCDay(), m: d.getUTCHours() * 60 + d.getUTCMinutes() }
}

export function isWeekend(t: number, mode: number): boolean {
  if (mode === 2) return false
  if (mode === 1) {
    const wd = new Date(t).getUTCDay()
    return wd === 0 || wd === 6
  }
  const { wd, m } = nyWeekdayMinute(t)
  return (wd === 5 && m >= 17 * 60) || wd === 6 || (wd === 0 && m < 18 * 60)
}

function inSession(t: number, mode: number): boolean {
  if (mode === 0) return true
  const { m } = nyWeekdayMinute(t)
  return (m >= 120 && m < 300) || (m >= 420 && m < 660)
}

function atrOf(bars: SmcBar[], len: number): Float64Array {
  const out = new Float64Array(bars.length)
  let a = 0
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i]
    const tr = i === 0 ? b.high - b.low : Math.max(b.high - b.low, Math.abs(b.high - bars[i - 1].close), Math.abs(b.low - bars[i - 1].close))
    a = i < len ? (a * i + tr) / (i + 1) : (a * (len - 1) + tr) / len
    out[i] = a
  }
  return out
}

/** Confirmed pivots, alternating (two highs in a row keep the more extreme), labelled HH/HL/LH/LL. */
export function smcPivots(bars: SmcBar[], len: number): SmcSwing[] {
  const raw: { idx: number; confirmIdx: number; price: number; high: boolean }[] = []
  for (let c = 2 * len; c < bars.length; c++) {
    const i = c - len
    let isH = true
    let isL = true
    for (let k = i - len; k <= i + len && (isH || isL); k++) {
      if (k === i) continue
      if (k < i ? bars[k].high >= bars[i].high : bars[k].high > bars[i].high) isH = false
      if (k < i ? bars[k].low <= bars[i].low : bars[k].low < bars[i].low) isL = false
    }
    for (const high of [true, false]) {
      if (high ? !isH : !isL) continue
      const price = high ? bars[i].high : bars[i].low
      const last = raw[raw.length - 1]
      if (last && last.high === high) {
        if (high ? price > last.price : price < last.price) raw[raw.length - 1] = { idx: i, confirmIdx: c, price, high }
        continue
      }
      raw.push({ idx: i, confirmIdx: c, price, high })
    }
  }
  let pH: number | null = null
  let pL: number | null = null
  return raw.map((s) => {
    let label: SmcLabel
    if (s.high) {
      label = pH === null ? 'H' : s.price > pH ? 'HH' : 'LH'
      pH = s.price
    } else {
      label = pL === null ? 'L' : s.price < pL ? 'LL' : 'HL'
      pL = s.price
    }
    return { ...s, label }
  })
}

interface Level {
  price: number
  idx: number
  broken: boolean
  swept: boolean
}

/** Break / sweep engine over one pivot set. Returns the per-bar structure trend. */
function runStructure(
  bars: SmcBar[],
  swings: SmcSwing[],
  internal: boolean,
  onBreak: (b: SmcBreak) => void,
  onSweep: ((s: SmcSweep) => void) | null,
): Int8Array {
  const n = bars.length
  const trendArr = new Int8Array(n)
  let trend = 0
  let hi: Level | null = null
  let lo: Level | null = null
  let si = 0
  for (let i = 0; i < n; i++) {
    const b = bars[i]
    if (hi && !hi.broken) {
      if (b.close > hi.price) {
        onBreak({ kind: trend === -1 ? 'CHoCH' : 'BOS', internal, dir: 1, idx: i, fromIdx: hi.idx, level: hi.price })
        hi.broken = true
        trend = 1
      } else if (b.high > hi.price && !hi.swept) {
        hi.swept = true
        onSweep?.({ dir: -1, idx: i, fromIdx: hi.idx, level: hi.price, extreme: b.high, source: internal ? 'internal' : 'swing' })
      }
    }
    if (lo && !lo.broken) {
      if (b.close < lo.price) {
        onBreak({ kind: trend === 1 ? 'CHoCH' : 'BOS', internal, dir: -1, idx: i, fromIdx: lo.idx, level: lo.price })
        lo.broken = true
        trend = -1
      } else if (b.low < lo.price && !lo.swept) {
        lo.swept = true
        onSweep?.({ dir: 1, idx: i, fromIdx: lo.idx, level: lo.price, extreme: b.low, source: internal ? 'internal' : 'swing' })
      }
    }
    while (si < swings.length && swings[si].confirmIdx === i) {
      const s = swings[si++]
      if (s.high) hi = { price: s.price, idx: s.idx, broken: false, swept: false }
      else lo = { price: s.price, idx: s.idx, broken: false, swept: false }
    }
    trendArr[i] = trend
  }
  return trendArr
}

/** Bucket key for an HTF in minutes: UTC-aligned intraday, New York 18:00 gold day for daily. */
function bucketKey(t: number, tfMin: number): number {
  if (tfMin >= 1440) return Math.floor((t + nyOffsetMinutes(t) * MIN - 18 * 60 * MIN) / (tfMin * MIN))
  return Math.floor(t / (tfMin * MIN))
}

function computeHtf(bars: SmcBar[], tfMin: number, swingLen: number): SmcHtf {
  const n = bars.length
  const hb: SmcBar[] = []
  const first: number[] = []
  const last: number[] = []
  const bucketOf = new Int32Array(n)
  let key = NaN
  for (let i = 0; i < n; i++) {
    const b = bars[i]
    const k = bucketKey(b.time, tfMin)
    if (k !== key) {
      key = k
      hb.push({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close })
      first.push(i)
      last.push(i)
    } else {
      const c = hb[hb.length - 1]
      c.high = Math.max(c.high, b.high)
      c.low = Math.min(c.low, b.low)
      c.close = b.close
      last[last.length - 1] = i
    }
    bucketOf[i] = hb.length - 1
  }
  const hs = smcPivots(hb, swingLen)
  const hbreaks: SmcBreak[] = []
  const htrend = runStructure(hb, hs, false, (e) => hbreaks.push(e), null)
  // dealing range after each HTF bar: last confirmed swing high / low
  const rh = new Float64Array(hb.length).fill(NaN)
  const rl = new Float64Array(hb.length).fill(NaN)
  let si = 0
  let curH = NaN
  let curL = NaN
  for (let k = 0; k < hb.length; k++) {
    while (si < hs.length && hs[si].confirmIdx === k) {
      const s = hs[si++]
      if (s.high) curH = s.price
      else curL = s.price
    }
    rh[k] = curH
    rl[k] = curL
  }
  const bias = new Int8Array(n)
  const rangeHigh = new Float64Array(n).fill(NaN)
  const rangeLow = new Float64Array(n).fill(NaN)
  for (let i = 0; i < n; i++) {
    const k = bucketOf[i] - 1 // last completed HTF bar (the current bucket is still forming)
    if (k < 0) continue
    bias[i] = htrend[k]
    rangeHigh[i] = rh[k]
    rangeLow[i] = rl[k]
  }
  const extremeIn = (k: number, high: boolean): number => {
    let bi = first[k]
    for (let i = first[k]; i <= last[k]; i++) if (high ? bars[i].high > bars[bi].high : bars[i].low < bars[bi].low) bi = i
    return bi
  }
  // an HTF event is known on the first chart bar after its HTF bar closed
  const knownAt = (k: number): number => Math.min(n - 1, last[k] + 1)
  return {
    tfMin,
    bias,
    rangeHigh,
    rangeLow,
    swings: hs.map((s) => ({ ...s, idx: extremeIn(s.idx, s.high), confirmIdx: knownAt(s.confirmIdx) })),
    breaks: hbreaks.map((e) => ({ ...e, idx: knownAt(e.idx), fromIdx: extremeIn(e.fromIdx, e.dir === 1) })),
  }
}

/** First later bar trading above high[i] (below low[i]); n when never. */
function nextBeyond(bars: SmcBar[], high: boolean): Int32Array {
  const n = bars.length
  const out = new Int32Array(n).fill(n)
  const st: number[] = []
  for (let k = 0; k < n; k++) {
    const v = high ? bars[k].high : bars[k].low
    while (st.length && (high ? v > bars[st[st.length - 1]].high : v < bars[st[st.length - 1]].low)) out[st.pop() as number] = k
    st.push(k)
  }
  return out
}

/** Run the full engine on chart candles. */
export function computeSmcTopDown(allBars: SmcBar[], opts: Partial<SmcOptions> = {}): SmcResult {
  const o: SmcOptions = { ...SMC_DEFAULTS, ...opts }
  const N = allBars.length
  const weekend = new Uint8Array(N)
  const keep: number[] = []
  for (let i = 0; i < N; i++) {
    if (isWeekend(allBars[i].time, o.weekend)) weekend[i] = 1
    else keep.push(i)
  }
  const bars = keep.map((i) => allBars[i])
  const n = bars.length
  const map = (i: number): number => keep[Math.max(0, Math.min(n - 1, i))]
  const atr = atrOf(bars, o.atrLen)

  const swings = smcPivots(bars, Math.max(1, Math.round(o.swingLen)))
  const internalSwings = smcPivots(bars, Math.max(1, Math.round(o.internalLen)))
  const breaks: SmcBreak[] = []
  const sweeps: SmcSweep[] = []
  const trend = runStructure(bars, swings, false, (e) => breaks.push(e), (s) => sweeps.push(s))
  const internalTrend = runStructure(bars, internalSwings, true, (e) => breaks.push(e), (s) => sweeps.push(s))

  // equal highs / lows from internal pivots
  const eqPools: SmcEqPool[] = []
  {
    const actH: SmcSwing[] = []
    const actL: SmcSwing[] = []
    const open: SmcEqPool[] = []
    let si = 0
    for (let i = 0; i < n; i++) {
      const b = bars[i]
      for (let k = open.length - 1; k >= 0; k--) {
        const p = open[k]
        if (p.high ? b.high > p.level : b.low < p.level) {
          p.takenIdx = i
          open.splice(k, 1)
          if (p.high ? b.close <= p.level : b.close >= p.level)
            sweeps.push({ dir: p.high ? -1 : 1, idx: i, fromIdx: p.idx2, level: p.level, extreme: p.high ? b.high : b.low, source: 'eq' })
        }
      }
      // pivots traded through are no longer candidates
      for (let k = actH.length - 1; k >= 0; k--) if (b.high > actH[k].price) actH.splice(k, 1)
      for (let k = actL.length - 1; k >= 0; k--) if (b.low < actL[k].price) actL.splice(k, 1)
      while (si < internalSwings.length && internalSwings[si].confirmIdx === i) {
        const s = internalSwings[si++]
        const pool = s.high ? actH : actL
        // a pivot taken out between its bar and its confirmation is not a candidate
        let alive = true
        for (let k = s.idx + 1; k <= i; k++) if (s.high ? bars[k].high > s.price : bars[k].low < s.price) alive = false
        if (!alive) continue
        const tol = o.eqAtr * atr[i]
        for (let k = pool.length - 1; k >= 0; k--) {
          const q = pool[k]
          if (Math.abs(q.price - s.price) <= tol) {
            const level = s.high ? Math.max(q.price, s.price) : Math.min(q.price, s.price)
            const p: SmcEqPool = { high: s.high, idx1: q.idx, idx2: s.idx, confirmIdx: i, level, takenIdx: null }
            eqPools.push(p)
            open.push(p)
            pool.splice(k, 1)
            break
          }
        }
        pool.push(s)
        if (pool.length > 30) pool.shift()
      }
    }
  }
  breaks.sort((a, b) => a.idx - b.idx || Number(a.internal) - Number(b.internal))
  sweeps.sort((a, b) => a.idx - b.idx)

  // fair value gaps
  const fvgs: SmcFvg[] = []
  {
    let open: SmcFvg[] = []
    const green = (x: SmcBar): boolean => x.close > x.open
    const red = (x: SmcBar): boolean => x.close < x.open
    for (let i = 2; i < n; i++) {
      const b = bars[i]
      if (open.length) {
        for (const f of open) if (f.dir === 1 ? b.low <= f.bottom : b.high >= f.top) f.mitigatedIdx = i
        open = open.filter((f) => f.mitigatedIdx === null)
      }
      const a = bars[i - 2]
      const m = bars[i - 1]
      const minSz = o.fvgMinAtr * atr[i]
      if (b.low > a.high && b.low - a.high >= minSz && (!o.fvg3c || (green(a) && green(m) && green(b)))) {
        const f: SmcFvg = { dir: 1, idx: i, top: b.low, bottom: a.high, mitigatedIdx: null }
        fvgs.push(f)
        open.push(f)
      } else if (b.high < a.low && a.low - b.high >= minSz && (!o.fvg3c || (red(a) && red(m) && red(b)))) {
        const f: SmcFvg = { dir: -1, idx: i, top: a.low, bottom: b.high, mitigatedIdx: null }
        fvgs.push(f)
        open.push(f)
      }
    }
  }

  const htf: SmcHtf[] = []
  for (const tf of [o.htf1Min, o.htf2Min]) if (tf > 0) htf.push(computeHtf(bars, tf, Math.max(1, Math.round(o.htfSwingLen > 0 ? o.htfSwingLen : o.swingLen))))

  const trades = setups(bars, o, atr, breaks, sweeps, fvgs, swings, internalSwings, eqPools, htf)

  // ---- map everything back to the chart's bar indices ----
  const mapSwing = (s: SmcSwing): SmcSwing => ({ ...s, idx: map(s.idx), confirmIdx: map(s.confirmIdx) })
  const fullI8 = (a: Int8Array): Int8Array => {
    const out = new Int8Array(N)
    for (let k = 0; k < n; k++) out[keep[k]] = a[k]
    for (let i = 1; i < N; i++) if (weekend[i]) out[i] = out[i - 1]
    return out
  }
  const fullF64 = (a: Float64Array): Float64Array => {
    const out = new Float64Array(N).fill(NaN)
    for (let k = 0; k < n; k++) out[keep[k]] = a[k]
    for (let i = 1; i < N; i++) if (weekend[i]) out[i] = out[i - 1]
    return out
  }
  const mapN = (i: number | null): number | null => (i === null ? null : map(i))
  return {
    swings: swings.map(mapSwing),
    internalSwings: internalSwings.map(mapSwing),
    breaks: breaks.map((e) => ({ ...e, idx: map(e.idx), fromIdx: map(e.fromIdx) })),
    sweeps: sweeps.map((s) => ({ ...s, idx: map(s.idx), fromIdx: map(s.fromIdx) })),
    eqPools: eqPools.map((p) => ({ ...p, idx1: map(p.idx1), idx2: map(p.idx2), confirmIdx: map(p.confirmIdx), takenIdx: mapN(p.takenIdx) })),
    fvgs: fvgs.map((f) => ({ ...f, idx: map(f.idx), mitigatedIdx: mapN(f.mitigatedIdx) })),
    htf: htf.map((h) => ({
      tfMin: h.tfMin,
      bias: fullI8(h.bias),
      rangeHigh: fullF64(h.rangeHigh),
      rangeLow: fullF64(h.rangeLow),
      swings: h.swings.map(mapSwing),
      breaks: h.breaks.map((e) => ({ ...e, idx: map(e.idx), fromIdx: map(e.fromIdx) })),
    })),
    trend: fullI8(trend),
    internalTrend: fullI8(internalTrend),
    trades: trades.map((t) => ({ ...t, sweepIdx: map(t.sweepIdx), breakIdx: map(t.breakIdx), fvgIdx: t.fvgIdx < 0 ? -1 : map(t.fvgIdx), entryIdx: map(t.entryIdx), exitIdx: mapN(t.exitIdx) })),
    weekend,
    atr: fullF64(atr),
  }
}

/** Top-down setups on the weekday-only bars (indices are into `bars`). One position at a time. */
function setups(
  bars: SmcBar[],
  o: SmcOptions,
  atr: Float64Array,
  breaks: SmcBreak[],
  sweeps: SmcSweep[],
  fvgs: SmcFvg[],
  swings: SmcSwing[],
  internalSwings: SmcSwing[],
  eqPools: SmcEqPool[],
  htf: SmcHtf[],
): SmcTrade[] {
  const n = bars.length
  const out: SmcTrade[] = []
  const upNext = nextBeyond(bars, true)
  const dnNext = nextBeyond(bars, false)
  const allSw = [...swings, ...internalSwings].sort((a, b) => a.confirmIdx - b.confirmIdx)
  let freeFrom = 0
  const biasAt = (i: number): number => {
    if (o.biasMode === 0 || !htf.length) return 0
    const a = htf[0].bias[i]
    if (o.biasMode === 2 && htf[1] && htf[1].bias[i] !== a) return 0
    return a
  }

  /** Untaken opposing liquidity beyond `from` known at bar i, nearest first (pivots of the last 2000 bars + EQ pools). */
  const liquidity = (i: number, dir: 1 | -1, from: number): number[] => {
    const c: number[] = []
    for (const s of allSw) {
      if (s.confirmIdx > i) break
      if (s.idx < i - 2000 || s.high !== (dir === 1)) continue
      if (dir === 1 ? s.price <= from : s.price >= from) continue
      const takenAt = dir === 1 ? upNext[s.idx] : dnNext[s.idx]
      if (takenAt > i) c.push(s.price)
    }
    for (const p of eqPools)
      if (p.confirmIdx <= i && (p.takenIdx === null || p.takenIdx > i) && p.high === (dir === 1) && (dir === 1 ? p.level > from : p.level < from)) c.push(p.level)
    return c.sort((a, b) => (dir === 1 ? a - b : b - a))
  }

  let sw = 0
  const lastSweep: Record<number, SmcSweep | null> = { 1: null, [-1]: null }
  for (const e of breaks) {
    while (sw < sweeps.length && sweeps[sw].idx <= e.idx) {
      const s = sweeps[sw++]
      lastSweep[s.dir] = s
    }
    if (!e.internal || e.idx < freeFrom || e.idx + 1 >= n) continue
    if (o.breakMode === 0 && e.kind !== 'CHoCH') continue
    const dir = e.dir
    if (o.biasMode > 0 && biasAt(e.idx) !== dir) continue
    if (!inSession(bars[e.idx].time, o.session)) continue
    const s = lastSweep[dir]
    const swept = s !== null && e.idx - s.idx <= o.sweepWindow
    if (o.requireSweep && !swept) continue
    // stop beyond the extreme between the sweep (or window start) and the break
    const from0 = swept && s ? s.idx : Math.max(0, e.idx - o.sweepWindow)
    let ext = dir === 1 ? Infinity : -Infinity
    for (let k = from0; k <= e.idx; k++) ext = dir === 1 ? Math.min(ext, bars[k].low) : Math.max(ext, bars[k].high)
    const stop = ext - dir * o.stopBufAtr * atr[e.idx]

    let entry: number
    let armIdx: number
    let fvgIdx = -1
    if (o.entryMode === 2) {
      entry = bars[e.idx + 1].open
      armIdx = e.idx + 1
    } else {
      // first FVG of the displacement: after the sweep, up to 2 bars after the break, not yet mitigated at the break
      const f = fvgs.find((g) => g.dir === dir && g.idx >= from0 + 2 && g.idx <= e.idx + 2 && (g.mitigatedIdx === null || g.mitigatedIdx > Math.max(g.idx, e.idx)))
      if (!f) continue
      fvgIdx = f.idx
      entry = o.entryMode === 1 ? (f.top + f.bottom) / 2 : dir === 1 ? f.top : f.bottom
      armIdx = Math.max(f.idx, e.idx) + 1
    }
    if (armIdx >= n) continue
    const risk = dir * (entry - stop)
    if (!(risk > 0) || risk > 10 * atr[e.idx]) continue
    if (o.premiumDiscount && htf.length) {
      const hh = htf[0].rangeHigh[e.idx]
      const ll = htf[0].rangeLow[e.idx]
      if (!Number.isFinite(hh) || !Number.isFinite(ll) || hh <= ll) continue
      const eq = (hh + ll) / 2
      if (dir === 1 ? entry > eq : entry < eq) continue
    }
    let target = entry + dir * o.targetR * risk
    if (o.targetMode === 0) {
      const liq = liquidity(e.idx, dir, entry).find((p) => (dir * (p - entry)) / risk >= o.minRR)
      if (liq !== undefined) target = liq
    }
    const rr = (dir * (target - entry)) / risk

    let fill = -1
    if (o.entryMode === 2) fill = armIdx
    else {
      for (let j = armIdx; j < Math.min(n, armIdx + o.expiry); j++) {
        const b = bars[j]
        if (dir === 1 ? b.low <= entry : b.high >= entry) {
          fill = j
          break
        }
        if (dir === 1 ? b.high >= target : b.low <= target) break // ran to the target without us
      }
    }
    if (fill < 0) continue
    const t: SmcTrade = { dir, sweepIdx: from0, breakIdx: e.idx, fvgIdx, entryIdx: fill, entryTime: bars[fill].time, entry, stop, target, exitIdx: null, exitTime: null, exitPrice: null, exitReason: null, r: null, rr }
    for (let j = fill; j < n; j++) {
      const b = bars[j]
      const hitS = dir === 1 ? b.low <= stop : b.high >= stop
      // on a limit fill bar only the stop counts (order inside the bar unknown)
      const hitT = (j > fill || o.entryMode === 2) && (dir === 1 ? b.high >= target : b.low <= target)
      if (!hitS && !hitT) continue
      t.exitIdx = j
      t.exitTime = b.time
      t.exitPrice = hitS ? stop : target
      t.exitReason = hitS ? 'SL' : 'TP'
      t.r = (dir * (t.exitPrice - entry)) / risk
      break
    }
    out.push(t)
    freeFrom = t.exitIdx ?? n
  }
  return out
}
