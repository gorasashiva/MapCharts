// Shared higher-timeframe helpers for the two Eagle ports.
//
// The MT4 / Pine originals read higher-timeframe bars with request.security. The chart indicator API only
// supplies the active timeframe's candles, so higher timeframes are rebuilt here by bucketing those candles
// (UTC-aligned: days from midnight UTC, weeks from Monday, months from the 1st). A bucket that contains the
// last chart candle is still forming; the models decide per use whether to count it.

import type { Candle } from '../core/types'
import { INTERVAL_MS, type Interval } from '../core/types'

export const DAY_MS = 86_400_000
const WEEK_MS = 7 * DAY_MS

/** Bucket size: a number of milliseconds, or calendar 'W' (Monday) / 'M' (month). */
export type Bucket = number | 'W' | 'M'

/** Bars of one aggregated timeframe, ascending by bucket start. */
export interface Bars {
  t: number[]
  h: number[]
  l: number[]
}

/** MT4 period in minutes (MN1 = 43200). Non-minute periods get a negative code so they never map upward. */
export function minuteCode(intervalMs: number): number {
  const sec = Math.round(intervalMs / 1000)
  if (sec >= 2_419_200) return 43_200
  return sec % 60 === 0 ? sec / 60 : -sec
}

// MT4 CalculateIntValue2 / CalculateIntValue: the next and the second-next higher period.
const NEXT1: Record<number, number> = { 1: 5, 5: 15, 15: 30, 30: 60, 60: 240, 240: 1440, 1440: 10080, 10080: 43200, 43200: 43200 }
const NEXT2: Record<number, number> = { 1: 15, 5: 30, 15: 60, 30: 240, 60: 1440, 240: 10080, 1440: 43200, 10080: 43200, 43200: 43200 }

export function nextHigher1(m: number): number {
  return NEXT1[m] ?? m
}

export function nextHigher2(m: number): number {
  return NEXT2[m] ?? m
}

/** Bucket for a period in minutes, or null when it is not a usable period. */
export function bucketOfMinutes(m: number): Bucket | null {
  if (m === 43_200) return 'M'
  if (m === 10_080) return 'W'
  return m > 0 ? m * 60_000 : null
}

export function bucketStart(t: number, b: Bucket): number {
  if (b === 'W') return Math.floor((t - 4 * DAY_MS) / WEEK_MS) * WEEK_MS + 4 * DAY_MS
  if (b === 'M') {
    const d = new Date(t)
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)
  }
  return Math.floor(t / b) * b
}

/** Fold one source bar into the bucket it falls in; returns that bucket's index. */
export function pushBar(bars: Bars, bucketT: number, h: number, l: number): number {
  const n = bars.t.length
  if (n === 0 || bucketT !== bars.t[n - 1]) {
    bars.t.push(bucketT)
    bars.h.push(h)
    bars.l.push(l)
  } else {
    bars.h[n - 1] = Math.max(bars.h[n - 1], h)
    bars.l[n - 1] = Math.min(bars.l[n - 1], l)
  }
  return bars.t.length - 1
}

/** Aggregate candles into buckets; `index[i]` is the bucket holding candle i. */
export function aggregate(candles: Candle[], b: Bucket): { bars: Bars; index: number[] } {
  const bars: Bars = { t: [], h: [], l: [] }
  const index: number[] = new Array(candles.length)
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i]
    index[i] = pushBar(bars, bucketStart(c.time, b), c.high, c.low)
  }
  return { bars, index }
}

/** Chart interval in ms: from the context when it names a known interval, else from the candle spacing. */
export function intervalMsOf(candles: Candle[], interval?: string): number {
  if (interval && interval in INTERVAL_MS) return INTERVAL_MS[interval as Interval]
  if (candles.length > 1) {
    const d = candles[1].time - candles[0].time
    if (d > 0) return d
  }
  return 60_000
}

/** Pine ta.tr(true): high - low on the first bar, otherwise the classic three-way range. */
export function trueRange(candles: Candle[]): number[] {
  return candles.map((c, i) =>
    i === 0
      ? c.high - c.low
      : Math.max(c.high - c.low, Math.abs(c.high - candles[i - 1].close), Math.abs(c.low - candles[i - 1].close)),
  )
}

/** Wilder ATR (ta.atr, RMA seeded by an SMA), NaN until the first full window. */
export function wilderAtr(candles: Candle[], length: number): number[] {
  const tr = trueRange(candles)
  const out = new Array<number>(candles.length).fill(Number.NaN)
  let seed = 0
  let prev = Number.NaN
  for (let i = 0; i < tr.length; i++) {
    if (i < length) {
      seed += tr[i]
      if (i === length - 1) prev = seed / length
    } else {
      prev = (prev * (length - 1) + tr[i]) / length
    }
    if (i >= length - 1) out[i] = prev
  }
  return out
}
