import { describe, expect, it } from 'vitest'
import { bulbMtfAlerts } from './detect.ts'
import { parseConfig } from './config.ts'
import { aggregateMtf, type MtfAlignSlot } from '../overlays/bulbArrowMtfModel.ts'
import type { Candle } from '../core/types'

const H = 3_600_000

/** 1H candles: a long fall then a long rise, so every timeframe ends up oversold, then overbought. */
function hours(): Candle[] {
  const out: Candle[] = []
  let p = 4000
  const start = Date.UTC(2026, 5, 1)
  for (let i = 0; i < 400; i++) {
    const step = i < 200 ? -4 + Math.sin(i) : 4 + Math.sin(i)
    const o = p
    p += step
    out.push({ time: start + i * H, open: o, high: Math.max(o, p) + 1, low: Math.min(o, p) - 1, close: p, volume: 1 })
  }
  return out
}

const slotsOf = (base: Candle[]): MtfAlignSlot[] => [
  { name: '4H', tfMs: 4 * H, bars: aggregateMtf(base, 240) },
  { name: '3H', tfMs: 3 * H, bars: aggregateMtf(base, 180) },
  { name: '2H', tfMs: 2 * H, bars: aggregateMtf(base, 120) },
  { name: '1H', tfMs: H, bars: base },
]

describe('bulbMtfAlerts', () => {
  const base = hours()
  const all = bulbMtfAlerts('XAUTUSD', base, slotsOf(base), base[0].time)

  it('alerts once when all four timeframes turn bottom, and once when they turn top', () => {
    const bulbs = all.filter((a) => a.key.includes('|bulb|'))
    expect(bulbs.map((a) => a.headline)).toEqual(['ALL 4 BULBS BOTTOM · 4H 3H 2H 1H', 'ALL 4 BULBS TOP · 4H 3H 2H 1H'])
    const rz = all.filter((a) => a.key.includes('|rz|'))
    expect(rz.map((a) => a.headline)).toEqual(['ALL 4 REVERSAL ZONES BOTTOM · 4H 3H 2H 1H', 'ALL 4 REVERSAL ZONES TOP · 4H 3H 2H 1H'])
    for (const a of all) {
      expect(a.caption).toContain('4H')
      expect(a.caption).toContain('1H close')
      expect(a.caption.length).toBeLessThanOrEqual(1024)
    }
  })

  it('only reports 1H closes after sinceTime, and the same alert on a later run', () => {
    const last = all[all.length - 1]
    const again = bulbMtfAlerts('XAUTUSD', base, slotsOf(base), last.time - H)
    expect(again.map((a) => a.key)).toContain(last.key)
    expect(bulbMtfAlerts('XAUTUSD', base, slotsOf(base), base[base.length - 1].time)).toEqual([])
  })

  it('reads the forming higher-timeframe candle only from 1H candles up to the close (no look-ahead)', () => {
    const cut = base.slice(0, 260)
    const early = bulbMtfAlerts('XAUTUSD', cut, slotsOf(base), base[0].time) // HTF lists hold later candles too
    const full = all.filter((a) => a.time <= cut[cut.length - 1].time)
    expect(early.map((a) => a.key)).toEqual(full.map((a) => a.key))
  })
})

describe('config bulbMtf', () => {
  it('is off by default and accepts a symbol list', () => {
    expect(parseConfig({}).bulbMtf).toBeNull()
    expect(parseConfig({ bulbMtf: {} }).bulbMtf).toEqual({ symbols: ['XAUTUSD'] })
    expect(() => parseConfig({ bulbMtf: { symbols: ['DOGE'] } })).toThrow(/bulbMtf/)
  })
})
