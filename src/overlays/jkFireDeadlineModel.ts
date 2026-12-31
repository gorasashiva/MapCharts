// Models for three Pine indicators from "3 indicators":
//   • Alive / Dead MACD (JK.txt): MACD crossover labels, MACD + DI candle colours, ATR targets and stop.
//   • Fire (Shanky's Fire edition.txt): 2 * (EMA 8 - EMA 21) / src histogram, grey rising / red falling.
//   • DeadLine (shanky's deadline.txt): PPO 5/34/5 signal-line cross Buy / Sell with the entry price carried forward.
// Pure functions of the candles, looking only backward, so bar replay (candles clipped at the cursor)
// shows exactly what the chart showed at that bar.

import type { Candle } from '../core/types'
import { emaSeries, wilderSeries } from '../indicators/helpers'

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
