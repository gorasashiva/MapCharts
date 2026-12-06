import type { Candle } from '../core/types'

export type EagleMode = 'Aggressive' | 'Scalping' | 'Day' | 'Swing' | 'Lazy'

export interface EagleScalpingOptions {
  mode: EagleMode
  atrLength: number
  riskMultiplier: number
  /**
   * Where the trade starts. 'pivot' is the original Pine script: entry at the pivot bar's close, drawn back on the
   * pivot even though the pivot is only known `pivotSide` bars later (so price has often passed the targets by the
   * time the label appears). 'confirmation' starts the trade on the bar that CONFIRMED the pivot, at that bar's close,
   * so the entry, stop and targets can actually be traded. The stop is still beyond the pivot's extreme.
   */
  entry?: 'pivot' | 'confirmation'
}

export const EAGLE_DEFAULTS: EagleScalpingOptions = {
  mode: 'Aggressive',
  atrLength: 14,
  riskMultiplier: 3,
}

export interface EagleSignal {
  /** Center bar of the confirmed pivot (the swing low / high itself). */
  index: number
  /** Bar the trade starts on: the pivot bar in 'pivot' mode, the confirming bar in 'confirmation' mode. Labels and levels begin here. */
  entryIndex: number
  /** Bar on which the right-hand pivot window finished. */
  confirmedAt: number
  dir: 1 | -1
  entry: number
  stop: number
  targets: number[]
  /** Last bar the historical risk levels reach. */
  endIndex: number
}

export interface EagleScalpingResult {
  pivotSide: number
  signals: EagleSignal[]
}

const WINDOW_SIZE: Record<EagleMode, number> = {
  Aggressive: 24,
  Scalping: 60,
  Day: 100,
  Swing: 300,
  Lazy: 500,
}

function atr(candles: Candle[], length: number): number[] {
  const tr = candles.map((c, i) =>
    i === 0
      ? c.high - c.low
      : Math.max(c.high - c.low, Math.abs(c.high - candles[i - 1].close), Math.abs(c.low - candles[i - 1].close)),
  )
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

function isPivotHigh(candles: Candle[], center: number, side: number): boolean {
  const price = candles[center].high
  for (let i = center - side; i < center; i++) if (candles[i].high >= price) return false
  for (let i = center + 1; i <= center + side; i++) if (candles[i].high > price) return false
  return true
}

function isPivotLow(candles: Candle[], center: number, side: number): boolean {
  const price = candles[center].low
  for (let i = center - side; i < center; i++) if (candles[i].low <= price) return false
  for (let i = center + 1; i <= center + side; i++) if (candles[i].low < price) return false
  return true
}

/** Confirmed swing pivots and the Eagle script's five ATR-based risk targets. */
export function computeEagleScalping(
  candles: Candle[],
  options: EagleScalpingOptions = EAGLE_DEFAULTS,
): EagleScalpingResult {
  const pivotSide = Math.floor(WINDOW_SIZE[options.mode] / 2)
  const atrLength = Math.max(1, Math.floor(options.atrLength))
  const riskMultiplier = Math.max(0.1, options.riskMultiplier)
  const atrValues = atr(candles, atrLength)
  const signals: EagleSignal[] = []

  for (let index = pivotSide; index + pivotSide < candles.length; index++) {
    const buy = isPivotLow(candles, index, pivotSide)
    const sell = isPivotHigh(candles, index, pivotSide)
    if (!buy && !sell) continue

    const pivot = candles[index]
    const startIndex = options.entry === 'confirmation' ? index + pivotSide : index
    const entry = candles[startIndex].close
    const riskBase = Number.isFinite(atrValues[index]) && atrValues[index] !== 0
      ? atrValues[index] * riskMultiplier
      : pivot.high - pivot.low
    const dir = buy ? 1 : -1
    const stop = buy ? pivot.low - riskBase : pivot.high + riskBase
    const risk = buy ? entry - stop : stop - entry
    if (signals.length) signals[signals.length - 1].endIndex = startIndex
    signals.push({
      index,
      entryIndex: startIndex,
      confirmedAt: index + pivotSide,
      dir,
      entry,
      stop,
      targets: [1, 2, 3, 4, 5].map((multiple) => entry + dir * risk * multiple),
      endIndex: candles.length - 1,
    })
  }

  return { pivotSide, signals }
}
