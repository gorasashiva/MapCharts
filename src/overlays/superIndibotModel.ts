import type { Candle } from '../core/types'

export interface SuperIndibotOptions {
  emaLengths: [number, number, number, number, number, number, number, number]
  extraEmaLength: number
  atrLength: number
  atrMultiplier: number
  takeProfitCount: number
  takeProfitFactor: number
}

export const SUPER_INDIBOT_DEFAULTS: SuperIndibotOptions = {
  emaLengths: [5, 11, 15, 18, 21, 24, 28, 34],
  extraEmaLength: 200,
  atrLength: 14,
  atrMultiplier: 2,
  takeProfitCount: 4,
  takeProfitFactor: 1,
}

export interface SuperIndibotTrade {
  index: number
  dir: 1 | -1
  entry: number
  stop: number
  targets: number[]
  /** Last bar the levels reach. The active trade is extended by the renderer. */
  endIndex: number
  exitIndex: number | null
}

export interface SuperIndibotResult {
  emas: number[][]
  extraEma: number[]
  atr: number[]
  bullish: boolean[]
  trades: SuperIndibotTrade[]
  tpHits: [number, number, number, number]
  stopHits: number
  accuracySamples: number
  successfulSignals: number
}

function ema(values: number[], length: number): number[] {
  const out = new Array<number>(values.length).fill(Number.NaN)
  const alpha = 2 / (length + 1)
  let previous = Number.NaN
  for (let i = 0; i < values.length; i++) {
    previous = Number.isNaN(previous) ? values[i] : (values[i] - previous) * alpha + previous
    out[i] = previous
  }
  return out
}

function atr(candles: Candle[], length: number): number[] {
  const out = new Array<number>(candles.length).fill(Number.NaN)
  let seed = 0
  let previous = Number.NaN
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i]
    const tr = i === 0
      ? c.high - c.low
      : Math.max(c.high - c.low, Math.abs(c.high - candles[i - 1].close), Math.abs(c.low - candles[i - 1].close))
    if (i < length) {
      seed += tr
      if (i === length - 1) previous = seed / length
    } else {
      previous = (previous * (length - 1) + tr) / length
    }
    if (i >= length - 1) out[i] = previous
  }
  return out
}

/** EMA ribbon crossovers, ATR risk levels, and the script's TP/SL hit counters. */
export function computeSuperIndibot(
  candles: Candle[],
  options: SuperIndibotOptions = SUPER_INDIBOT_DEFAULTS,
): SuperIndibotResult {
  const closes = candles.map((c) => c.close)
  const emas = options.emaLengths.map((length) => ema(closes, Math.max(1, Math.floor(length))))
  const extraEma = ema(closes, Math.max(1, Math.floor(options.extraEmaLength)))
  const atrLength = Math.max(1, Math.floor(options.atrLength))
  const atrValues = atr(candles, atrLength)
  const tpCount = Math.max(1, Math.min(4, Math.floor(options.takeProfitCount)))
  const tpHits: [number, number, number, number] = [0, 0, 0, 0]
  const trades: SuperIndibotTrade[] = []
  let active: SuperIndibotTrade | undefined
  let activeTpHits: boolean[] = []
  let accuracyRecorded = false
  let stopHits = 0
  let accuracySamples = 0
  let successfulSignals = 0
  const bullish: boolean[] = []

  for (let i = 0; i < candles.length; i++) {
    const prevFast = i > 0 ? emas[1][i - 1] : Number.NaN
    const prevSlow = i > 0 ? emas[7][i - 1] : Number.NaN
    const fast = emas[1][i]
    const slow = emas[7][i]
    bullish.push(slow < fast)
    const long = i > 0 && fast > slow && prevFast <= prevSlow
    const short = i > 0 && slow > fast && prevSlow <= prevFast

    if (long || short) {
      if (active && active.exitIndex === null) active.endIndex = i - 1
      const dir = long ? 1 : -1
      const entry = candles[i].close
      const risk = atrValues[i] * options.atrMultiplier
      active = {
        index: i,
        dir,
        entry,
        stop: entry - dir * risk,
        targets: Array.from({ length: tpCount }, (_, k) => entry + dir * risk * options.takeProfitFactor * (k + 1)),
        endIndex: candles.length - 1,
        exitIndex: null,
      }
      trades.push(active)
      activeTpHits = new Array(tpCount).fill(false)
      accuracyRecorded = false
    }

    if (!active || active.exitIndex !== null || !Number.isFinite(active.stop)) continue
    const candle = candles[i]
    const stopped = active.dir > 0 ? candle.low <= active.stop : candle.high >= active.stop
    let firstTargetHit = false
    let allTargetsHit = true
    for (let k = 0; k < active.targets.length; k++) {
      const targetHit = active.dir > 0 ? candle.high >= active.targets[k] : candle.low <= active.targets[k]
      if (targetHit && !activeTpHits[k]) {
        activeTpHits[k] = true
        tpHits[k]++
      }
      if (k === 0) firstTargetHit = targetHit
      if (!activeTpHits[k]) allTargetsHit = false
    }
    if (!accuracyRecorded && (stopped || firstTargetHit)) {
      accuracySamples++
      if (firstTargetHit && !stopped) successfulSignals++
      accuracyRecorded = true
    }
    if (stopped || allTargetsHit) {
      if (stopped) stopHits++
      active.exitIndex = i
      active.endIndex = i
    }
  }

  return {
    emas,
    extraEma,
    atr: atrValues,
    bullish,
    trades,
    tpHits,
    stopHits,
    accuracySamples,
    successfulSignals,
  }
}
