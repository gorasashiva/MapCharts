import { describe, expect, it } from 'vitest'
import { computeIofedFvg, IOFED_FVG_DEFAULTS, type IofedBar } from './iofedFvgBprModel'

const bar = (i: number, o: number, h: number, l: number, c: number): IofedBar => ({ time: i * 60, open: o, high: h, low: l, close: c })

// 13 flat bars (range 1) so ATR(14) is seeded on bar 13, then a bullish 3-candle gap at bars 13-15
const gapSeries = (): IofedBar[] => {
  const bars: IofedBar[] = []
  for (let i = 0; i < 13; i++) bars.push(bar(i, 10, 10.5, 9.5, 10))
  bars.push(bar(13, 9, 10, 8.5, 9.5))     // gap low is this bar's high = 10
  bars.push(bar(14, 9.5, 13, 9.4, 12.8))  // displacement: bullish, close > open
  bars.push(bar(15, 12.5, 14, 12, 13.5))  // low 12 > high[13] = 10: bullish FVG 10..12
  return bars
}

const noBias = { ...IOFED_FVG_DEFAULTS, useBias: false }

describe('iofedFvgBprModel', () => {
  it('detects a bullish FVG and signals a buy on a partial, bullish retrace into it, stop at the gap bottom', () => {
    const bars = gapSeries()
    bars.push(bar(16, 11.5, 12.6, 11.2, 12.3)) // taps 12, wick stays above 10, bullish candle
    const r = computeIofedFvg(bars, noBias)
    const bull = r.zones.filter((z) => z.dir === 1)
    expect(bull).toHaveLength(1)
    expect(bull[0].top).toBeCloseTo(12, 9)
    expect(bull[0].bottom).toBeCloseTo(10, 9)
    expect(bull[0].born).toBe(15)
    expect(r.signals).toHaveLength(1)
    expect(r.signals[0]).toMatchObject({ index: 16, side: 1, zone: bull[0].id, bpr: false })
    expect(r.signals[0].stop).toBeCloseTo(10, 9)
  })

  it('a close through the far edge mitigates the gap, which then never signals', () => {
    const bars = gapSeries()
    bars.push(bar(16, 11, 11.5, 8.8, 9)) // closes below the bottom (10): mitigated
    bars.push(bar(17, 9.5, 12.6, 9.2, 12.3)) // would have been a valid retrace if still alive
    const r = computeIofedFvg(bars, noBias)
    const z = r.zones[0]
    expect(z.dir).toBe(1)
    expect(z.deadAt).toBe(16)
    expect(r.signals).toHaveLength(0)
  })

  it('with requireDisp, a gap whose middle candle is bearish is not created', () => {
    const bars = gapSeries()
    bars[14] = bar(14, 12.8, 13, 9.4, 9.5) // middle candle closes below its open
    const r = computeIofedFvg(bars, noBias)
    expect(r.zones.filter((z) => z.dir === 1)).toHaveLength(0)
  })
})
