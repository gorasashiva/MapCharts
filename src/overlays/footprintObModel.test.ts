import { describe, expect, it } from 'vitest'
import { computeFootprintObs, footprintShape } from './footprintObModel'
import type { FpBar } from './footprintSignalsModel'

const RS = 0.5
/** A bar from row volumes: vols[i] is the volume at row lo + i (split half buy, half sell). */
function bar(time: number, lo: number, vols: number[], open: number, close: number): FpBar {
  const rows = new Map<number, [number, number]>()
  vols.forEach((v, i) => v > 0 && rows.set(lo + i, [v / 2, v / 2]))
  const top = (lo + vols.length) * RS
  return { time, open, high: top - 0.01, low: lo * RS, close, rows }
}
/** A quiet bar far above everything (does not touch the earlier rows). */
const away = (time: number, row: number, close = (row + 0.5) * RS) => bar(time, row, [5], close, close)

describe('footprintShape', () => {
  it('finds the POC, the HVA around it and the thin rows', () => {
    const sh = footprintShape(bar(0, 100, [10, 70, 100, 80, 5, 4, 30], 50, 53).rows, { hvaPct: 0.6, hvaRows: 3, lvaPct: 0.25, lvaRows: 2 })!
    expect(sh.pocRow).toBe(102)
    expect(sh.hva).toEqual([101, 103])
    expect(sh.lvas).toEqual([[104, 105]])
  })
  it('no HVA when the POC stands alone', () => {
    expect(footprintShape(bar(0, 100, [10, 100, 10], 50, 51).rows, { hvaPct: 0.6, hvaRows: 3, lvaPct: 0.25, lvaRows: 2 })!.hva).toBeNull()
  })
})

describe('computeFootprintObs', () => {
  it('Type 1: naked POC + HVA, bullish when the close is above the POC', () => {
    const k = bar(0, 100, [20, 70, 100, 80, 40, 30], 50.1, 52.9) // POC row 102, close row 105
    const obs = computeFootprintObs([k, away(1, 120)], RS)
    expect(obs.length).toBe(1)
    expect(obs[0].types).toEqual([1])
    expect(obs[0].side).toBe(1)
    expect([obs[0].bottom, obs[0].top]).toEqual([50.5, 52])
    expect(obs[0].state).toBe('active')
  })

  it('Type 2: close ≥ 5 rows from the POC, no HVA needed', () => {
    const k = bar(0, 100, [100, 20, 20, 20, 20, 20, 20], 50.2, 53.4) // POC row 100, close row 106
    const obs = computeFootprintObs([k], RS)
    expect(obs[0].types).toEqual([2])
    expect([obs[0].bottom, obs[0].top]).toEqual([50, 50.5])
    // 4 rows away is not far enough
    const near = bar(0, 100, [100, 20, 20, 20, 20], 50.2, 52.3)
    expect(computeFootprintObs([near], RS)).toEqual([])
  })

  it('Type 3: HVA + an LVA between the POC and the close', () => {
    const k = bar(0, 100, [70, 100, 80, 5, 4, 30, 30], 50.2, 52.7) // HVA 100–102, LVA 103–104, close row 105
    const obs = computeFootprintObs([k], RS)
    expect(obs[0].types).toEqual([1, 3])
    expect(obs[0].lva).toEqual([51.5, 52.5])
  })

  it('bearish: close below the POC', () => {
    const k = bar(0, 100, [30, 30, 4, 5, 80, 100, 70], 53.4, 50.3) // POC row 105, close row 100
    const obs = computeFootprintObs([k], RS)
    expect(obs[0].side).toBe(-1)
    expect(obs[0].types).toEqual([1, 2, 3])
  })

  it('a later candle trading the POC tests it; a close beyond the zone breaks it', () => {
    const k = bar(0, 100, [20, 70, 100, 80, 40, 30], 50.1, 52.9) // zone 50.5–52, POC row 102 (51–51.5)
    const test = bar(1, 102, [10, 10], 52, 51.6) // trades 51–51.99, closes inside the zone
    const brk = bar(2, 98, [10, 10], 50, 49.2) // closes below 50.5
    expect(computeFootprintObs([k, away(1, 120), test], RS)[0].state).toBe('tested')
    const o = computeFootprintObs([k, test, brk], RS)[0]
    expect(o.testIndex).toBe(1)
    expect(o.breakIndex).toBe(2)
    expect(o.state).toBe('broken')
  })

  it('a close inside the POC row gives no block; types can be switched off', () => {
    expect(computeFootprintObs([bar(0, 100, [20, 100, 20], 50.6, 50.7)], RS)).toEqual([])
    const k = bar(0, 100, [20, 70, 100, 80, 40, 30], 50.1, 52.9)
    expect(computeFootprintObs([k], RS, { type1: false })).toEqual([])
  })
})
