import { describe, expect, it } from 'vitest'
import type { IofedBar } from './iofedFvgBprModel'
import { computeObSd, OBSD_DEFAULTS } from './obSdModel'

const bar = (i: number, o: number, h: number, l: number, c: number): IofedBar => ({ time: i * 60, open: o, high: h, low: l, close: c })

describe('obSdModel', () => {
  it('a base of small candles followed by a strong bull impulse makes one demand zone, base body to base low', () => {
    // 14 flat bars (range 1) seed ATR(14) = 1; bar 14 is a small base, bar 15 a big bullish impulse
    const bars: IofedBar[] = []
    for (let i = 0; i < 14; i++) bars.push(bar(i, 10, 10.5, 9.5, 10))
    bars.push(bar(14, 10, 10.4, 9.8, 10.1))
    bars.push(bar(15, 10.1, 13, 10, 12.8))
    const r = computeObSd(bars, { ...OBSD_DEFAULTS, showOB: false, reqFVG: false })
    expect(r.zones).toHaveLength(1)
    const z = r.zones[0]
    expect(z).toMatchObject({ kind: 'sd', bull: true, tag: 'Demand DBR', endIdx: null, tests: 0 })
    expect(z.top).toBeCloseTo(10.1, 6) // highest base body
    expect(z.bot).toBeCloseTo(9.5, 6) // lowest base wick
    expect(z.left).toBe(10) // five base candles back from the impulse (bars 10-14)
  })

  it('with the imbalance required and no gap, the same impulse makes no zone', () => {
    const bars: IofedBar[] = []
    for (let i = 0; i < 14; i++) bars.push(bar(i, 10, 10.5, 9.5, 10))
    bars.push(bar(14, 10, 10.4, 9.8, 10.1))
    bars.push(bar(15, 10.1, 13, 10, 12.8))
    const r = computeObSd(bars, { ...OBSD_DEFAULTS, showOB: false, reqFVG: true })
    expect(r.zones).toHaveLength(0)
  })

  it('on a swinging series, structure and zones are produced and every zone has top above bottom', () => {
    const bars: IofedBar[] = []
    let prev = 100
    for (let i = 0; i < 200; i++) {
      // rising with swings, so closes make new pivot highs (a pure sine never breaks its own pivots)
      const c = 100 + 0.3 * i + 6 * Math.sin(i / 3)
      bars.push(bar(i, prev, Math.max(prev, c) + 1, Math.min(prev, c) - 1, c))
      prev = c
    }
    const r = computeObSd(bars, { ...OBSD_DEFAULTS, showStruct: true })
    expect(r.structure.length).toBeGreaterThan(0)
    expect(r.zones.length).toBeGreaterThan(0)
    for (const z of r.zones) {
      expect(z.top).toBeGreaterThan(z.bot)
      expect(z.left).toBeLessThan(bars.length)
    }
  })
})
