// Models for three Pine indicators from "3 indicators":
//   • Alive / Dead MACD (JK.txt): MACD crossover labels, MACD + DI candle colours, ATR targets and stop.
//   • Fire (Shanky's Fire edition.txt): 2 * (EMA 8 - EMA 21) / src histogram, grey rising / red falling.
//   • DeadLine (shanky's deadline.txt): PPO 5/34/5 signal-line cross Buy / Sell with the entry price carried forward.
// Pure functions of the candles, looking only backward, so bar replay (candles clipped at the cursor)
// shows exactly what the chart showed at that bar.

import type { Candle } from '../core/types.ts'
import { emaSeries, wilderSeries } from '../indicators/helpers.ts'

type Series = (number | null)[]

/** Pine input.source choices offered as a dropdown. */
export const SOURCE_OPTIONS = [
  { value: 0, label: 'close' },
  { value: 1, label: 'hl2' },
  { value: 2, label: 'hlc3' },
  { value: 3, label: 'ohlc4' },
  { value: 4, label: 'open' },
]

export function sourceSeries(candles: Candle[], source: number): number[] {
  switch (Math.round(source)) {
    case 1:
      return candles.map((c) => (c.high + c.low) / 2)
    case 2:
      return candles.map((c) => (c.high + c.low + c.close) / 3)
    case 3:
      return candles.map((c) => (c.open + c.high + c.low + c.close) / 4)
    case 4:
      return candles.map((c) => c.open)
    default:
      return candles.map((c) => c.close)
  }
}

/**
 * True when the last candle is still forming (Pine: not barstate.isconfirmed). The bar length comes from
 * the spacing of the last bars; in bar replay the last bar's close lies in the past, so it counts as closed.
 */
export function lastBarOpen(candles: Candle[], now = Date.now()): boolean {
  const n = candles.length
  if (n < 2) return false
  let step = Infinity
  for (let i = Math.max(1, n - 4); i < n; i++) {
    const d = candles[i].time - candles[i - 1].time
    if (d > 0 && d < step) step = d
  }
  return Number.isFinite(step) && candles[n - 1].time + step > now
}

const sub = (a: Series, b: Series): Series => a.map((v, i) => (v === null || b[i] === null ? null : v - (b[i] as number)))

/** ta.crossover(a, b) at bar i. */
function crossover(a: Series, b: Series, i: number): boolean {
  if (i < 1) return false
  const a0 = a[i]
  const b0 = b[i]
  const a1 = a[i - 1]
  const b1 = b[i - 1]
  return a0 !== null && b0 !== null && a1 !== null && b1 !== null && a0 > b0 && a1 <= b1
}

const tr = (candles: Candle[], i: number): number => {
  const c = candles[i]
  if (i === 0) return c.high - c.low
  const pc = candles[i - 1].close
  return Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc))
}

/** ta.atr: RMA of the true range (first bar's range = high - low). */
function atrSeries(candles: Candle[], len: number): Series {
  return wilderSeries(candles.map((_, i) => tr(candles, i)), len)
}

/** ta.dmi(diLen, adxSmoothing): +DI, -DI and ADX (Wilder). */
export function dmi(candles: Candle[], diLen: number, adxLen: number): { plus: Series; minus: Series; adx: Series } {
  const n = candles.length
  const pdm: Series = new Array(n).fill(null)
  const mdm: Series = new Array(n).fill(null)
  const trs: Series = new Array(n).fill(null)
  for (let i = 1; i < n; i++) {
    const up = candles[i].high - candles[i - 1].high
    const down = candles[i - 1].low - candles[i].low
    pdm[i] = up > down && up > 0 ? up : 0
    mdm[i] = down > up && down > 0 ? down : 0
    trs[i] = tr(candles, i)
  }
  const trur = wilderSeries(trs, diLen)
  const sp = wilderSeries(pdm, diLen)
  const sm = wilderSeries(mdm, diLen)
  const plus: Series = new Array(n).fill(null)
  const minus: Series = new Array(n).fill(null)
  const dx: Series = new Array(n).fill(null)
  for (let i = 0; i < n; i++) {
    const t = trur[i]
    const p = sp[i]
    const m = sm[i]
    if (t === null || p === null || m === null || t === 0) continue
    const pl = (100 * p) / t
    const mi = (100 * m) / t
    plus[i] = pl
    minus[i] = mi
    const s = pl + mi
    dx[i] = Math.abs(pl - mi) / (s === 0 ? 1 : s)
  }
  const adx = wilderSeries(dx, adxLen).map((v) => (v === null ? null : 100 * v))
  return { plus, minus, adx }
}

// ---------------------------------------------------------------------------
// Alive / Dead MACD
// ---------------------------------------------------------------------------

export interface AliveDeadOptions {
  fast: number
  slow: number
  sigLen: number
  wait: boolean
  adxLen: number
  adxMin: number
  atrLen: number
  m1: number
  m2: number
  m3: number
  ms: number
}

export const ALIVE_DEAD_DEFAULTS: AliveDeadOptions = { fast: 12, slow: 26, sigLen: 9, wait: true, adxLen: 14, adxMin: 0, atrLen: 14, m1: 1, m2: 2, m3: 3, ms: 1.2 }

export interface AliveDeadResult {
  alive: boolean[]
  dead: boolean[]
  /** Candle colour per bar: 1 green, -1 red, 0 white. */
  color: (1 | -1 | 0)[]
  /** Active side per bar after that bar's signal: 1 buy, -1 sell, 0 none yet. */
  dir: (1 | -1 | 0)[]
  entry: Series
  tp1: Series
  tp2: Series
  tp3: Series
  sl: Series
}

export function computeAliveDead(candles: Candle[], o: AliveDeadOptions, lastOpen = false): AliveDeadResult {
  const n = candles.length
  const close = candles.map((c) => c.close)
  const macd = sub(emaSeries(close, o.fast), emaSeries(close, o.slow))
  const sig = emaSeries(macd, o.sigLen)
  const hist = sub(macd, sig)
  const { plus, minus, adx } = dmi(candles, o.adxLen, o.adxLen)
  const atr = atrSeries(candles, o.atrLen)
  const r: AliveDeadResult = {
    alive: new Array(n).fill(false),
    dead: new Array(n).fill(false),
    color: new Array(n).fill(0),
    dir: new Array(n).fill(0),
    entry: new Array(n).fill(null),
    tp1: new Array(n).fill(null),
    tp2: new Array(n).fill(null),
    tp3: new Array(n).fill(null),
    sl: new Array(n).fill(null),
  }
  let dir: 1 | -1 | 0 = 0
  let entry: number | null = null
  let unit: number | null = null
  for (let i = 0; i < n; i++) {
    const ready = !o.wait || !(lastOpen && i === n - 1)
    const alive = ready && crossover(macd, sig, i)
    const dead = ready && crossover(sig, macd, i)
    r.alive[i] = alive
    r.dead[i] = dead
    const h = hist[i]
    const p = plus[i]
    const m = minus[i]
    const a = adx[i]
    const strong = a !== null && a >= o.adxMin
    const bull = h !== null && p !== null && m !== null && h > 0 && p > m && strong
    const bear = h !== null && p !== null && m !== null && h < 0 && m > p && strong
    r.color[i] = alive || (bull && !dead) ? 1 : dead || bear ? -1 : 0
    if (alive || dead) {
      dir = alive ? 1 : -1
      entry = close[i]
      unit = atr[i]
    }
    r.dir[i] = dir
    if (dir !== 0 && entry !== null && unit !== null) {
      r.entry[i] = entry
      r.tp1[i] = entry + dir * unit * o.m1
      r.tp2[i] = entry + dir * unit * o.m2
      r.tp3[i] = entry + dir * unit * o.m3
      r.sl[i] = entry - dir * unit * o.ms
    }
  }
  return r
}

// ---------------------------------------------------------------------------
// Fire (AO 8/21)
// ---------------------------------------------------------------------------

export interface FireOptions {
  source: number
  fastLen: number
  slowLen: number
  mult: number
}

export const FIRE_DEFAULTS: FireOptions = { source: 2, fastLen: 8, slowLen: 21, mult: 2 }

export interface FireResult {
  osc: Series
  rising: boolean[]
}

export function computeFire(candles: Candle[], o: FireOptions): FireResult {
  const src = sourceSeries(candles, o.source)
  const diff = sub(emaSeries(src, o.fastLen), emaSeries(src, o.slowLen))
  const osc: Series = diff.map((d, i) => (d === null || src[i] === 0 ? null : (o.mult * d) / src[i]))
  const rising = osc.map((v, i) => i > 0 && v !== null && osc[i - 1] !== null && v > (osc[i - 1] as number))
  return { osc, rising }
}

// ---------------------------------------------------------------------------
// DeadLine (PPO 5/34/5)
// ---------------------------------------------------------------------------

export interface DeadLineOptions {
  source: number
  fastLen: number
  slowLen: number
  sigLen: number
  confirmOnly: boolean
}

export const DEADLINE_DEFAULTS: DeadLineOptions = { source: 0, fastLen: 5, slowLen: 34, sigLen: 5, confirmOnly: true }

export interface DeadLineResult {
  buy: boolean[]
  sell: boolean[]
  dir: (1 | -1 | 0)[]
  entry: Series
}

export function computeDeadLine(candles: Candle[], o: DeadLineOptions, lastOpen = false): DeadLineResult {
  const n = candles.length
  const src = sourceSeries(candles, o.source)
  const slow = emaSeries(src, o.slowLen)
  const fast = emaSeries(src, o.fastLen)
  const ppo: Series = fast.map((f, i) => {
    const s = slow[i]
    return f === null || s === null || s === 0 ? null : ((f - s) / s) * 100
  })
  const sig = emaSeries(ppo, o.sigLen)
  const r: DeadLineResult = { buy: new Array(n).fill(false), sell: new Array(n).fill(false), dir: new Array(n).fill(0), entry: new Array(n).fill(null) }
  let dir: 1 | -1 | 0 = 0
  let entry: number | null = null
  for (let i = 0; i < n; i++) {
    const ready = !o.confirmOnly || !(lastOpen && i === n - 1)
    const buy: boolean = ready && crossover(ppo, sig, i) && dir !== 1
    const sell: boolean = !buy && ready && crossover(sig, ppo, i) && dir !== -1
    if (buy || sell) {
      dir = buy ? 1 : -1
      entry = candles[i].close
    }
    r.buy[i] = buy
    r.sell[i] = sell
    r.dir[i] = dir
    r.entry[i] = entry
  }
  return r
}

// ---------------------------------------------------------------------------
// Other timeframe (Pine indicator(timeframe = ...)): the chart's candles are combined into
// higher-timeframe candles, the model runs on those, and the result is mapped back onto chart bars.
// Built from the chart's own candles, so it works the same live, in bar replay and in the
// Strategy Tester. Only timeframes above the chart's, and a whole multiple of it, are possible.
// ---------------------------------------------------------------------------

/** Timeframe dropdown, in minutes; 0 = the chart's timeframe. */
export const TIMEFRAME_OPTIONS = [
  { value: 0, label: 'Chart' },
  { value: 1, label: '1m' },
  { value: 3, label: '3m' },
  { value: 5, label: '5m' },
  { value: 15, label: '15m' },
  { value: 30, label: '30m' },
  { value: 60, label: '1h' },
  { value: 120, label: '2h' },
  { value: 240, label: '4h' },
  { value: 360, label: '6h' },
  { value: 720, label: '12h' },
  { value: 1440, label: '1D' },
  { value: 10080, label: '1W' },
]

const WEEK_OFFSET_MS = 4 * 86_400_000 // weeks start Monday 00:00 UTC (1970-01-01 was a Thursday)

export interface TfMap {
  /** Higher-timeframe candles the model runs on. */
  htf: Candle[]
  /** The last higher-timeframe candle is still forming (only kept when not waiting for closes). */
  lastOpen: boolean
  /** Per chart bar: index into htf whose value that bar shows, -1 for none. */
  value: number[]
  /** Per htf candle: chart bar where its signals show (the bar that closes it), -1 for none. */
  event: number[]
}

/** Smallest gap between bars: the chart's bar length. */
export function chartStepMs(candles: Candle[]): number {
  let step = Infinity
  for (let i = Math.max(1, candles.length - 60); i < candles.length; i++) {
    const d = candles[i].time - candles[i - 1].time
    if (d > 0 && d < step) step = d
  }
  return step
}

/**
 * Map chart candles onto `tfMin` candles, or null to use the chart's own timeframe
 * (Chart selected, or a timeframe that is not above the chart's and a whole multiple of it).
 * waitClose: a higher-timeframe value (and its signal) shows only once that candle has closed,
 * on the chart bar that closes it, then holds until the next close — no repainting.
 * Otherwise each chart bar shows its own higher-timeframe candle, including the one still forming.
 */
export function mapToTimeframe(candles: Candle[], tfMin: number, waitClose: boolean, now = Date.now()): TfMap | null {
  const n = candles.length
  if (!(tfMin > 0) || n < 2) return null
  const step = chartStepMs(candles)
  const tfMs = tfMin * 60_000
  if (!Number.isFinite(step) || tfMs <= step || tfMs % step !== 0) return null
  const offset = tfMin === 10080 ? WEEK_OFFSET_MS : 0
  const bucketOf = (t: number): number => Math.floor((t - offset) / tfMs) * tfMs + offset

  const all: Candle[] = []
  const closeIdx: number[] = []
  const bucketIdx: number[] = new Array(n)
  for (let i = 0; i < n; i++) {
    const c = candles[i]
    const b = bucketOf(c.time)
    const last = all[all.length - 1]
    if (!last || last.time !== b) {
      all.push({ ...c, time: b })
      closeIdx.push(i)
    } else {
      last.high = Math.max(last.high, c.high)
      last.low = Math.min(last.low, c.low)
      last.close = c.close
      last.volume += c.volume
      closeIdx[closeIdx.length - 1] = i
    }
    bucketIdx[i] = all.length - 1
  }
  const lastBucket = all[all.length - 1]
  const lastComplete = candles[n - 1].time + step >= lastBucket.time + tfMs && !lastBarOpen(candles, now)

  if (waitClose) {
    const htf = lastComplete ? all : all.slice(0, -1)
    const value = bucketIdx.map((b, i) => (b < htf.length && closeIdx[b] === i ? b : b - 1))
    return { htf, lastOpen: false, value, event: closeIdx.slice(0, htf.length) }
  }
  return { htf: all, lastOpen: !lastComplete, value: bucketIdx, event: closeIdx }
}

/** Per chart bar, the higher-timeframe value it shows. */
export function mapSeries<T>(s: T[], m: TfMap, fill: T): T[] {
  return m.value.map((k) => (k < 0 ? fill : s[k]))
}

/** Higher-timeframe events (signals) on the chart bar that closes their candle. */
export function mapEvents(e: boolean[], m: TfMap): boolean[] {
  const out: boolean[] = new Array(m.value.length).fill(false)
  e.forEach((v, k) => {
    if (v && m.event[k] >= 0) out[m.event[k]] = true
  })
  return out
}

/** Alive / Dead MACD on a chart, optionally computed on another timeframe. */
export function aliveDeadOnChart(candles: Candle[], o: AliveDeadOptions, tfMin: number, waitClose: boolean, now = Date.now()): AliveDeadResult {
  const m = mapToTimeframe(candles, tfMin, waitClose, now)
  if (!m) return computeAliveDead(candles, o, lastBarOpen(candles, now))
  const r = computeAliveDead(m.htf, o, m.lastOpen)
  return {
    alive: mapEvents(r.alive, m),
    dead: mapEvents(r.dead, m),
    color: mapSeries<1 | -1 | 0>(r.color, m, 0),
    dir: mapSeries<1 | -1 | 0>(r.dir, m, 0),
    entry: mapSeries(r.entry, m, null),
    tp1: mapSeries(r.tp1, m, null),
    tp2: mapSeries(r.tp2, m, null),
    tp3: mapSeries(r.tp3, m, null),
    sl: mapSeries(r.sl, m, null),
  }
}

/** Fire on a chart, optionally computed on another timeframe. */
export function fireOnChart(candles: Candle[], o: FireOptions, tfMin: number, waitClose: boolean, now = Date.now()): FireResult & { cross: (1 | -1 | 0)[] } {
  const m = mapToTimeframe(candles, tfMin, waitClose, now)
  const htf = m ? m.htf : candles
  const r = computeFire(htf, o)
  // Zero crosses on closed candles only (the forming one can still flip back).
  const lastOpen = m ? m.lastOpen : lastBarOpen(candles, now)
  const up: boolean[] = r.osc.map((v, i) => i > 0 && !(lastOpen && i === htf.length - 1) && v !== null && r.osc[i - 1] !== null && (r.osc[i - 1] as number) <= 0 && v > 0)
  const dn: boolean[] = r.osc.map((v, i) => i > 0 && !(lastOpen && i === htf.length - 1) && v !== null && r.osc[i - 1] !== null && (r.osc[i - 1] as number) >= 0 && v < 0)
  if (!m) return { ...r, cross: up.map((u, i) => (u ? 1 : dn[i] ? -1 : 0)) }
  const mu = mapEvents(up, m)
  const md = mapEvents(dn, m)
  return { osc: mapSeries(r.osc, m, null), rising: mapSeries(r.rising, m, false), cross: mu.map((u, i) => (u ? 1 : md[i] ? -1 : 0)) }
}

/** DeadLine on a chart, optionally computed on another timeframe. */
export function deadLineOnChart(candles: Candle[], o: DeadLineOptions, tfMin: number, waitClose: boolean, now = Date.now()): DeadLineResult {
  const m = mapToTimeframe(candles, tfMin, waitClose, now)
  if (!m) return computeDeadLine(candles, o, lastBarOpen(candles, now))
  const r = computeDeadLine(m.htf, o, m.lastOpen)
  return { buy: mapEvents(r.buy, m), sell: mapEvents(r.sell, m), dir: mapSeries<1 | -1 | 0>(r.dir, m, 0), entry: mapSeries(r.entry, m, null) }
}
