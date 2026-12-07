// Eagle Scalping System V4 — chart port of the Pine v6 script in `1.txt`.
//
// Pine logic reproduced here:
//  - Confirmed swing pivots: a bar is a sell (buy) pivot when its high (low) is the extreme of a centred window of
//    `side` bars each way, with `side = floor(window / 2)` from the trading mode. Ties go to the newest bar, as
//    ta.highestbars / ta.lowestbars do. A pivot is only known `side + 1` bars after it forms, so it is drawn on the
//    pivot bar and its trade starts from the pivot bar's close.
//  - Higher-timeframe confirmation (on by default): the HTF bar holding the pivot must itself be a pivot on the
//    next one and, when available, the second-next timeframe.
//  - Provisional ("edge") signal: on the newest chart bar, the last closed bar is the extreme of the last
//    `side + 1` bars. Its levels take over the displayed levels, as in the script.
//  - Levels: entry = close of the signal bar; stop = extreme of that bar ± ATR × multiplier; targets at 1R..5R.
//
// Simplification: the Pine script checks that the latest HTF pivot is the one holding the candidate. Here the
// candidate's HTF bar must itself be a pivot. The HTF bars are rebuilt from the chart candles (see eagleTf.ts).

import type { Candle } from '../core/types'
import {
  aggregate,
  bucketOfMinutes,
  minuteCode,
  nextHigher1,
  nextHigher2,
  wilderAtr,
  type Bars,
} from './eagleTf'

export type EagleV4Mode = 'Aggressive' | 'Scalping' | 'Day' | 'Swing' | 'Lazy'

export interface EagleV4Options {
  mode: EagleV4Mode
  useHtf: boolean
  atrLength: number
  riskMultiplier: number
  /** Chart interval in ms (drives the higher-timeframe mapping). */
  intervalMs: number
}

export const EAGLE_V4_DEFAULTS: Omit<EagleV4Options, 'intervalMs'> = {
  mode: 'Aggressive',
  useHtf: true,
  atrLength: 14,
  riskMultiplier: 3,
}

export const EAGLE_V4_WINDOW: Record<EagleV4Mode, number> = {
  Aggressive: 24,
  Scalping: 60,
  Day: 100,
  Swing: 300,
  Lazy: 500,
}

export interface EagleV4Signal {
  /** 1 = buy, -1 = sell. */
  dir: 1 | -1
  /** Chart bar of the swing (or of the last closed bar for a provisional signal). */
  index: number
  /** True for the provisional "edge" signal on the newest closed bar. */
  provisional: boolean
  entry: number
  stop: number
  /** Five R-multiple targets, 1R..5R. */
  targets: number[]
}

export interface EagleV4Result {
  pivotSide: number
  /** Every marker, in the order the script would draw them. */
  signals: EagleV4Signal[]
  /** Levels the script displays: the newest signal (the provisional one wins on the newest bar). */
  levels: EagleV4Signal | null
}

/** Pine ta.pivothigh / ta.pivotlow with newest-wins ties. `lastIdx` is the newest bar allowed on the right. */
function isPivot(arr: number[], c: number, side: number, isHigh: boolean, lastIdx: number): boolean {
  if (c - side < 0 || c + side > lastIdx) return false
  const v = arr[c]
  for (let j = c - side; j < c; j++) if (isHigh ? arr[j] > v : arr[j] < v) return false
  for (let j = c + 1; j <= c + side; j++) if (isHigh ? arr[j] >= v : arr[j] <= v) return false
  return true
}

/**
 * Edge test on a higher timeframe, following the script's edge data. `hc` is the HTF bar holding the newest chart
 * bar. When the previous chart bar sits in the same HTF bar, the current HTF bar must be the extreme of the last
 * side + 1 bars; otherwise the previous HTF bar must be the extreme of the last side + 2 bars.
 */
function edgeHtfOk(bars: Bars, hc: number, inCurrent: boolean, side: number, isHigh: boolean): boolean {
  const arr = isHigh ? bars.h : bars.l
  const cur = arr[hc]
  if (inCurrent) {
    if (hc - side < 0) return false
    for (let j = hc - side; j < hc; j++) if (isHigh ? arr[j] > cur : arr[j] < cur) return false
    return true
  }
  if (hc - side - 1 < 0) return false
  const prev = arr[hc - 1]
  if (isHigh ? !(prev > cur) : !(prev < cur)) return false
  for (let j = hc - side - 1; j < hc - 1; j++) if (isHigh ? arr[j] > prev : arr[j] < prev) return false
  return true
}

function levelsFor(
  candles: Candle[],
  atrValues: number[],
  index: number,
  dir: 1 | -1,
  riskMultiplier: number,
  provisional: boolean,
): EagleV4Signal {
  const bar = candles[index]
  const entry = bar.close
  const pivotAtr = atrValues[index]
  const riskBase = Number.isFinite(pivotAtr) && pivotAtr !== 0 ? pivotAtr * riskMultiplier : bar.high - bar.low
  const stop = dir === 1 ? bar.low - riskBase : bar.high + riskBase
  const risk = dir === 1 ? entry - stop : stop - entry
  return {
    dir,
    index,
    provisional,
    entry,
    stop,
    targets: [1, 2, 3, 4, 5].map((k) => entry + dir * risk * k),
  }
}

export function computeEagleV4(candles: Candle[], options: EagleV4Options): EagleV4Result {
  const n = candles.length
  const side = Math.floor(EAGLE_V4_WINDOW[options.mode] / 2)
  const empty: EagleV4Result = { pivotSide: side, signals: [], levels: null }
  if (n < 2 * side + 2) return empty

  const highs = candles.map((c) => c.high)
  const lows = candles.map((c) => c.low)
  const atrValues = wilderAtr(candles, Math.max(1, Math.floor(options.atrLength)))

  const cm = minuteCode(options.intervalMs)
  const m1 = nextHigher1(cm)
  const m2 = nextHigher2(cm)
  const b1 = options.useHtf && m1 !== cm ? bucketOfMinutes(m1) : null
  const use1 = b1 !== null
  const b2 = use1 && m2 !== m1 ? bucketOfMinutes(m2) : null
  const use2 = b2 !== null
  const htf1 = b1 !== null ? aggregate(candles, b1) : null
  const htf2 = b2 !== null ? aggregate(candles, b2) : null

  const htfPivotOk = (isHigh: boolean, c: number): boolean => {
    if (htf1 && !isPivot(isHigh ? htf1.bars.h : htf1.bars.l, htf1.index[c], side, isHigh, htf1.bars.t.length - 2)) return false
    if (htf2 && !isPivot(isHigh ? htf2.bars.h : htf2.bars.l, htf2.index[c], side, isHigh, htf2.bars.t.length - 2)) return false
    return true
  }

  const signals: EagleV4Signal[] = []
  let levels: EagleV4Signal | null = null

  // Confirmed pivots: candidate c is confirmed on bar c + side + 1. Sell is pushed before buy, as in the script.
  for (let c = side; c <= n - 2 - side; c++) {
    if (isPivot(highs, c, side, true, n - 2) && htfPivotOk(true, c)) {
      const s = levelsFor(candles, atrValues, c, -1, options.riskMultiplier, false)
      signals.push(s)
      levels = s
    }
    if (isPivot(lows, c, side, false, n - 2) && htfPivotOk(false, c)) {
      const s = levelsFor(candles, atrValues, c, 1, options.riskMultiplier, false)
      signals.push(s)
      levels = s
    }
  }

  // Provisional edge signal on the newest closed bar (candles[n - 2]); it is evaluated after the confirmed ones.
  const e = n - 2
  if (n - 1 > side + 1) {
    const chartEdge = (isHigh: boolean): boolean => {
      const arr = isHigh ? highs : lows
      if (e - side < 0) return false
      const v = arr[e]
      for (let j = e - side; j < e; j++) if (isHigh ? arr[j] > v : arr[j] < v) return false
      return true
    }
    const htfEdge = (htf: { bars: Bars; index: number[] } | null, isHigh: boolean): boolean => {
      if (!htf) return true
      const last = n - 1
      return edgeHtfOk(htf.bars, htf.index[last], htf.index[last - 1] === htf.index[last], side, isHigh)
    }
    if (chartEdge(true) && htfEdge(htf1, true) && htfEdge(htf2, true)) {
      const s = levelsFor(candles, atrValues, e, -1, options.riskMultiplier, true)
      signals.push(s)
      levels = s
    }
    if (chartEdge(false) && htfEdge(htf1, false) && htfEdge(htf2, false)) {
      const s = levelsFor(candles, atrValues, e, 1, options.riskMultiplier, true)
      signals.push(s)
      levels = s
    }
  }

  return { pivotSide: side, signals, levels }
}
