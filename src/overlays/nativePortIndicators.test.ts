import { describe, expect, it } from 'vitest'
import type { Candle } from '../core/types'
import { computeEagleScalping } from './eagleScalpingModel'
import { computeSuperIndibot, SUPER_INDIBOT_DEFAULTS } from './superIndibotModel'

function candles(closes: number[], highOffset = 1, lowOffset = 1): Candle[] {
  return closes.map((close, i) => ({
    time: i * 60_000,
    open: close,
    high: close + highOffset,
    low: close - lowOffset,
    close,
    volume: 1,
  }))
}

describe('Eagle Scalping V4 port', () => {
  it('only emits a pivot after the right-side confirmation bars and builds five R-multiple targets', () => {
    const cs = candles(Array.from({ length: 35 }, (_, i) => 100 + Math.abs(i - 15)), 0.1, 0.1)
    const result = computeEagleScalping(cs, { mode: 'Aggressive', atrLength: 2, riskMultiplier: 3 })
    const lowPivot = result.signals.find((signal) => signal.dir === 1)
    expect(result.pivotSide).toBe(12)
    expect(lowPivot).toMatchObject({ index: 15, confirmedAt: 27, dir: 1 })
    expect(lowPivot?.targets).toHaveLength(5)
    expect(lowPivot?.stop).toBeLessThan(lowPivot?.entry ?? 0)
    expect(lowPivot?.targets[4]).toBeGreaterThan(lowPivot?.targets[0] ?? 0)
  })

  it('uses the mode window size and keeps each historical level set through the next pivot', () => {
    const base = candles(Array.from({ length: 80 }, (_, i) => 100 + Math.sin(i / 3) * 5), 0.1, 0.1)
    const result = computeEagleScalping(base, { mode: 'Scalping', atrLength: 14, riskMultiplier: 3 })
    expect(result.pivotSide).toBe(30)
    expect(result.signals.length).toBeGreaterThan(0)
    for (const signal of result.signals) {
      expect(signal.confirmedAt).toBe(signal.index + 30)
      expect(signal.targets).toHaveLength(5)
      expect(signal.endIndex).toBeGreaterThanOrEqual(signal.index)
      expect(signal.dir === 1 ? signal.stop < signal.entry : signal.stop > signal.entry).toBe(true)
    }
  })
})

describe('SUPER INDIBOT port', () => {
  it('matches the configured EMA ribbon and creates ATR-sized cross trades', () => {
    const cs = candles(Array.from({ length: 250 }, (_, i) => 100 + Math.sin(i / 8) * 10 + i * 0.02), 0.5, 0.5)
    const result = computeSuperIndibot(cs)
    expect(result.emas).toHaveLength(8)
    expect(result.emas.map((series) => series.length)).toEqual(Array(8).fill(cs.length))
    expect(result.trades.length).toBeGreaterThan(0)
    for (const trade of result.trades) {
      expect(trade.targets).toHaveLength(SUPER_INDIBOT_DEFAULTS.takeProfitCount)
      if (Number.isFinite(trade.stop)) {
        expect(trade.dir === 1 ? trade.stop < trade.entry : trade.stop > trade.entry).toBe(true)
      }
      expect(trade.endIndex).toBeGreaterThanOrEqual(trade.index)
    }
  })

  it('honors target count and avoids signals when the fast and slow ribbon EMAs do not cross', () => {
    const cs = candles(Array.from({ length: 50 }, () => 100))
    const flat = computeSuperIndibot(cs, { ...SUPER_INDIBOT_DEFAULTS, takeProfitCount: 2 })
    expect(flat.trades).toHaveLength(0)
    expect(flat.atr[13]).toBe(2)

    const changing = candles(Array.from({ length: 100 }, (_, i) => i < 20 ? 100 : 100 + Math.sin((i - 20) / 5) * 10))
    const result = computeSuperIndibot(changing, { ...SUPER_INDIBOT_DEFAULTS, takeProfitCount: 2 })
    expect(result.trades.length).toBeGreaterThan(0)
    expect(result.trades.every((trade) => trade.targets.length === 2)).toBe(true)
  })
})
