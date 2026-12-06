import { describe, expect, it } from 'vitest'
import type { Candle } from '../core/types'
import { computeGannFans, gannLine } from './gannFanModel'

const M = 15 * 60_000
const bar = (i: number, mid: number, half = 0.5): Candle => ({ time: i * M, open: mid, high: mid + half, low: mid - half, close: mid, volume: 1 })

/** Falling into a low at bar 10, a steep rally to a swing high at bar 20, then a pullback. */
function series(rallyPerBar: number): Candle[] {
  const c: Candle[] = []
  for (let i = 0; i < 10; i++) c.push(bar(i, 100 + (10 - i) * 0.3))
  for (let i = 10; i <= 20; i++) c.push(bar(i, 100 + (i - 10) * rallyPerBar))
  for (let i = 21; i < 45; i++) c.push(bar(i, 100 + 10 * rallyPerBar - (i - 20) * 0.4))
  return c
}

describe('computeGannFans', () => {
  it('anchors an up fan at the swing low of a leg steeper than 45°', () => {
    const fans = computeGannFans(series(2), { pivotBars: 5, unitAtr: 0.5 })
    const up = fans.find((f) => f.dir === 1)
    expect(up).toBeDefined()
    if (!up) return
    expect(up.anchorIndex).toBe(10)
    expect(up.price).toBeCloseTo(99.5)
    expect(up.angle).toBeGreaterThanOrEqual(45)
    expect(up.fromIndex).toBe(25) // leg end (bar 20) confirmed 5 bars later
    expect(gannLine(up, 1, 4)).toBeCloseTo(up.price + 4 * up.unit)
    expect(gannLine(up, 0.125, 8)).toBeCloseTo(up.price + up.unit)
  })

  it('skips a leg flatter than the minimum angle', () => {
    const fans = computeGannFans(series(2), { pivotBars: 5, unitAtr: 0.5, minAngle: 89.9 })
    expect(fans.find((f) => f.anchorIndex === 10)).toBeUndefined()
  })
})
