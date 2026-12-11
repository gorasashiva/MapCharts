import { describe, expect, it } from 'vitest'
import { computeSdAlpha, sdAtr, type SdBar } from './sdAlphaModel'

// flat bars of range 2 around `mid`, with spike bars inserted where needed
const flat = (n: number, mid = 100): SdBar[] => Array.from({ length: n }, () => ({ high: mid + 1, low: mid - 1, close: mid }))
const opts = { swingLen: 2, keepN: 20, widthMult: 2.5, atrLen: 3 }

describe('sdAlphaModel', () => {
  it('ATR is Wilder RMA seeded with an SMA, undefined before the length', () => {
    const a = sdAtr(flat(5), 3)
    expect(Number.isNaN(a[1])).toBe(true)
    expect(a[2]).toBeCloseTo(2, 9)
    expect(a[4]).toBeCloseTo(2, 9)
  })

  it('a confirmed swing high makes a supply zone: top = the high, ATR × width / 10 thick, drawn from the pivot bar', () => {
    const bars = flat(12)
    bars[6] = { high: 105, low: 99, close: 100 }
    const r = computeSdAlpha(bars, opts)
    const z = r.zones.find((x) => x.side === 'supply')!
    expect(z.start).toBe(6)
    expect(z.createdAt).toBe(8) // known swingLen bars later
    expect(z.top).toBe(105)
    // ATR at the pivot bar: TRs 2,2,2,2,2,(6) → RMA(3) = (2·2 + 6)/3
    expect(z.top - z.bottom).toBeCloseTo((((2 * 2 + 6) / 3) * 2.5) / 10, 9)
  })

  it('a swing low makes a demand zone: bottom = the low', () => {
    const bars = flat(12)
    bars[6] = { high: 101, low: 95, close: 100 }
    const z = computeSdAlpha(bars, opts).zones.find((x) => x.side === 'demand')!
    expect(z.bottom).toBe(95)
    expect(z.top).toBeGreaterThan(95)
  })

  it('a close above a supply top removes the zone and records a BOS at the top, from the pivot to the breaking bar', () => {
    const bars = flat(14)
    bars[6] = { high: 105, low: 99, close: 100 }
    bars[12] = { high: 106, low: 100, close: 105.5 }
    const r = computeSdAlpha(bars, opts)
    expect(r.zones.some((x) => x.side === 'supply' && x.start === 6)).toBe(false)
    expect(r.bos).toContainEqual({ side: 'supply', price: 105, start: 6, end: 12 })
  })

  it('a wick through the zone is not a break: only the close counts', () => {
    const bars = flat(14)
    bars[6] = { high: 105, low: 99, close: 100 }
    bars[12] = { high: 107, low: 100, close: 104 }
    expect(computeSdAlpha(bars, opts).bos.filter((b) => b.side === 'supply')).toEqual([])
  })

  it('skips a zone within 2 ATR of an existing one and keeps only the newest keepN', () => {
    const bars = flat(30)
    bars[6] = { high: 105, low: 99, close: 100 }
    bars[12] = { high: 104.9, low: 99, close: 100 } // middle within 2 ATR of the first: skipped
    expect(computeSdAlpha(bars, opts).zones.filter((x) => x.side === 'supply').map((z) => z.start)).toEqual([6])
    bars[12] = { high: 150, low: 99, close: 100 }
    bars[20] = { high: 400, low: 99, close: 100 }
    expect(computeSdAlpha(bars, { ...opts, keepN: 2 }).zones.filter((x) => x.side === 'supply').map((z) => z.start)).toEqual([12, 20])
  })

  it('makes no zone while the ATR is not yet defined', () => {
    const bars = flat(12)
    bars[3] = { high: 105, low: 99, close: 100 }
    expect(computeSdAlpha(bars, { ...opts, atrLen: 10 }).zones).toEqual([])
  })
})
