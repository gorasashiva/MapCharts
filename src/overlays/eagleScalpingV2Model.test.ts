import { describe, expect, it } from 'vitest'
import type { Candle } from '../core/types'
import { computeEagleV2, EAGLE_V2_DEFAULTS, type EagleV2Options } from './eagleScalpingV2Model'
import { computeEagleV4, EAGLE_V4_DEFAULTS } from './eagleScalpingV4Model'

const FIVE_MIN = 300_000
const START = Date.UTC(2026, 0, 5)

/** Deterministic oscillating series: swings every few bars with a slow drift and a little noise. */
function wave(n: number): Candle[] {
  const out: Candle[] = []
  let prev = 100
  for (let i = 0; i < n; i++) {
    const mid = 100 + 8 * Math.sin(i / 4.7) + 3 * Math.sin(i / 1.3) + i * 0.002
    const noise = Math.sin(i * 12.9898) * 0.4
    const open = prev
    const close = mid + noise
    const high = Math.max(open, close) + 0.6 + Math.abs(Math.sin(i * 3.1))
    const low = Math.min(open, close) - 0.6 - Math.abs(Math.cos(i * 2.3))
    out.push({ time: START + i * FIVE_MIN, open, high, low, close, volume: 1 })
    prev = close
  }
  return out
}

const v2Options = (over: Partial<EagleV2Options> = {}): EagleV2Options => ({
  ...EAGLE_V2_DEFAULTS,
  intervalMs: FIVE_MIN,
  ...over,
})

describe('Eagle Scalping V2 model (2.txt)', () => {
  const candles = wave(1200)

  it('stores alternating arrows spaced by at least GAP bars', () => {
    const r = computeEagleV2(candles, v2Options({ mode: 0 }))
    expect(r.arrows.length).toBeGreaterThan(3)
    for (let i = 1; i < r.arrows.length; i++) {
      expect(r.arrows[i].dir).not.toBe(r.arrows[i - 1].dir)
      expect(r.arrows[i].time - r.arrows[i - 1].time).toBeGreaterThanOrEqual(5 * FIVE_MIN)
    }
  })

  it('places each arrow beyond the bar it marks', () => {
    const r = computeEagleV2(candles, v2Options({ mode: 0, zeroOffset: false }))
    for (const a of r.arrows) {
      const bar = candles[a.index]
      if (a.dir === 1) expect(a.price).toBeLessThan(bar.low)
      else expect(a.price).toBeGreaterThan(bar.high)
    }
  })

  it('builds levels for the latest arrow with the stop beyond entry and 1R..5R ordered', () => {
    const r = computeEagleV2(candles, v2Options({ mode: 0 }))
    expect(r.levels).not.toBeNull()
    const L = r.levels!
    expect(L.index).toBe(r.arrows[r.arrows.length - 1].index)
    if (L.dir === 1) {
      expect(L.stop).toBeLessThan(L.entry)
      expect(L.targets.every((t, i) => i === 0 || t > L.targets[i - 1])).toBe(true)
    } else {
      expect(L.stop).toBeGreaterThan(L.entry)
      expect(L.targets.every((t, i) => i === 0 || t < L.targets[i - 1])).toBe(true)
    }
  })

  it('dashboard has seven rows; the chart row mirrors the latest arrow and smaller periods are N/A', () => {
    const r = computeEagleV2(candles, v2Options({ mode: 0 }))
    const rows = r.dashboard.rows
    expect(rows).toHaveLength(7)
    expect(rows[1].available).toBe(true)
    expect(rows[0].available).toBe(false)
    expect(rows[1].value).toBe(r.arrows[r.arrows.length - 1].dir)
    expect(r.dashboard.buys + r.dashboard.sells).toBeLessThanOrEqual(7)
  })

  it('bar-by-bar history mode also produces alternating arrows', () => {
    const r = computeEagleV2(candles.slice(0, 600), v2Options({ mode: 0, liveHistory: true, showBars: 600 }))
    expect(r.arrows.length).toBeGreaterThan(0)
    for (let i = 1; i < r.arrows.length; i++) expect(r.arrows[i].dir).not.toBe(r.arrows[i - 1].dir)
  })

  it('returns an empty result for no candles and for too little history', () => {
    expect(computeEagleV2([], v2Options()).arrows).toEqual([])
    expect(computeEagleV2(wave(10), v2Options({ mode: 4 })).arrows).toEqual([])
  })
})

describe('Eagle Scalping V4 model (1.txt)', () => {
  const candles = wave(1200)
  const opts = { ...EAGLE_V4_DEFAULTS, intervalMs: FIVE_MIN }

  it('draws markers on bars that qualify, each once the next bar has opened', () => {
    const r = computeEagleV4(candles, { ...opts, mode: 'Scalping', useHtf: false })
    expect(r.signals.length).toBeGreaterThan(3)
    for (const s of r.signals) {
      expect(s.index).toBeGreaterThanOrEqual(r.pivotSide)
      expect(s.index + 1).toBeLessThanOrEqual(candles.length - 1)
    }
  })

  it('never moves or removes a marker when newer candles arrive (no repaint)', () => {
    const key = (s: { index: number; dir: number; entry: number; stop: number }) => `${s.index}|${s.dir}|${s.entry}|${s.stop}`
    for (const useHtf of [false, true]) {
      let prev: Set<string> | null = null
      for (let N = 400; N < 460; N++) {
        const cur = new Set(computeEagleV4(candles.slice(0, N), { ...opts, mode: 'Aggressive', useHtf }).signals.map(key))
        if (prev) for (const k of prev) expect(cur.has(k)).toBe(true)
        prev = cur
      }
    }
  })

  it('takes the displayed levels from the newest signal, with the stop on the correct side', () => {
    const r = computeEagleV4(candles, { ...opts, mode: 'Aggressive' })
    expect(r.levels).not.toBeNull()
    const L = r.levels!
    if (L.dir === 1) expect(L.stop).toBeLessThan(L.entry)
    else expect(L.stop).toBeGreaterThan(L.entry)
    expect(L.targets).toHaveLength(5)
  })

  it('higher-timeframe confirmation only removes signals', () => {
    const off = computeEagleV4(candles, { ...opts, mode: 'Aggressive', useHtf: false })
    const on = computeEagleV4(candles, { ...opts, mode: 'Aggressive', useHtf: true })
    expect(on.signals.length).toBeLessThanOrEqual(off.signals.length)
  })
})
