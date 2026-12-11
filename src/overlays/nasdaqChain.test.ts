import { describe, expect, it } from 'vitest'
import { bsPrice, impliedVol, nasdaqUnderlying, num, parseNasdaqChain, type RawRow } from './nasdaqChain'
import { nyTime, optionExpiryMs } from './nyClock'

const YEAR_MS = 365 * 86_400_000

describe('num', () => {
  it('parses Nasdaq strings', () => {
    expect(num('$1,340.83')).toBe(1340.83)
    expect(num('+2.69')).toBe(2.69)
    expect(num('-14.53')).toBe(-14.53)
    expect(num('1,830')).toBe(1830)
    expect(num('--')).toBeNaN()
    expect(num(null)).toBeNaN()
  })
})

describe('nasdaqUnderlying', () => {
  const info = {
    primaryData: { lastSalePrice: '$340.8335', netChange: '+2.6935', lastTradeTimestamp: 'Dec 11, 2026 7:44 AM ET' },
    secondaryData: { lastSalePrice: '$338.18', netChange: '-14.53', lastTradeTimestamp: 'Closed at Dec 10, 2026 4:00 PM ET' },
  }
  it('pre-market: previous close is the last regular close, options priced there', () => {
    const u = nasdaqUnderlying(info, '2026-12-11', 0)!
    expect(u.price).toBeCloseTo(340.8335)
    expect(u.prevClose).toBeCloseTo(338.18)
    expect(u.pricingSpot).toBeCloseTo(338.18)
    expect(u.pricingTime).toBe(nyTime('2026-12-10', 16, 0))
  })
  it("after the close: previous close is the day before the snapshot's", () => {
    const u = nasdaqUnderlying(info, '2026-12-10', 0)!
    expect(u.prevClose).toBeCloseTo(352.71)
    expect(u.pricingSpot).toBeCloseTo(338.18)
  })
  it('regular session: uses the live price and net change', () => {
    const live = { primaryData: { lastSalePrice: '$340.00', netChange: '+1.82', lastTradeTimestamp: 'Dec 11, 2026 11:00 AM ET' }, secondaryData: null }
    const u = nasdaqUnderlying(live, '2026-12-11', 123)!
    expect(u.prevClose).toBeCloseTo(338.18)
    expect(u.pricingSpot).toBe(340)
    expect(u.pricingTime).toBe(123)
  })
  it('returns null without prices', () => {
    expect(nasdaqUnderlying({}, '2026-12-11', 0)).toBeNull()
  })
})

describe('impliedVol', () => {
  it('inverts Black-Scholes', () => {
    for (const [call, k] of [[true, 350], [false, 320], [true, 340]] as const) {
      const p = bsPrice(call, 338, k, 0.27, 20 / 365)
      expect(impliedVol(call, p, 338, k, 20 / 365)).toBeCloseTo(0.27, 4)
    }
  })
  it('is NaN for prices no IV in range explains', () => {
    expect(impliedVol(true, 0, 338, 350, 0.1)).toBeNaN()
    expect(impliedVol(true, 400, 338, 350, 0.1)).toBeNaN()
  })
})

describe('parseNasdaqChain', () => {
  const S = 338
  const pricingTime = nyTime('2026-12-10', 16, 0)
  const u = { price: S, prevClose: S, pricingSpot: S, pricingTime }
  const exp = optionExpiryMs('2026-12-18')
  const years = (exp - pricingTime) / YEAR_MS
  const strikes = [320, 330, 340, 350, 360]
  const fmt = (v: number) => v.toFixed(2)
  const row = (k: number, iv: number, over: Partial<RawRow> = {}): RawRow => ({
    strike: String(k),
    c_Last: fmt(bsPrice(true, S, k, iv, years)),
    c_Bid: '--',
    c_Ask: '--',
    c_Volume: '1,200',
    c_Openinterest: '5,000',
    p_Last: fmt(bsPrice(false, S, k, iv, years)),
    p_Bid: '--',
    p_Ask: '--',
    p_Volume: '300',
    p_Openinterest: '2,000',
    ...over,
  })

  it('reads the expiry groups, OI and volume and solves one IV per strike', () => {
    const rows = parseNasdaqChain([{ expirygroup: 'December 18, 2026' }, ...strikes.map((k) => row(k, 0.3))], u)
    expect(rows).toHaveLength(10)
    const call340 = rows.find((r) => r[1] === 1 && r[2] === 340)!
    expect(call340[0]).toBe(exp)
    expect(call340[3]).toBe(5000)
    expect(call340[5]).toBe(1200)
    expect(rows.find((r) => r[1] === 0 && r[2] === 340)![3]).toBe(2000)
    for (const r of rows) expect(r[4]).toBeCloseTo(0.3, 1)
  })

  it('fills strikes without a usable price from their neighbours', () => {
    const raw = strikes.map((k) => (k === 350 ? row(k, 0.3, { c_Last: '--' }) : row(k, 0.3)))
    const rows = parseNasdaqChain([{ expirygroup: 'December 18, 2026' }, ...raw], u)
    expect(rows.find((r) => r[2] === 350)![4]).toBeCloseTo(0.3, 1)
  })

  it('median-filters a stale print', () => {
    const raw = strikes.map((k) => (k === 330 ? row(k, 0.3, { p_Last: fmt(bsPrice(false, S, k, 0.9, years)) }) : row(k, 0.3)))
    const rows = parseNasdaqChain([{ expirygroup: 'December 18, 2026' }, ...raw], u)
    expect(rows.find((r) => r[2] === 330)![4]).toBeCloseTo(0.3, 1)
  })

  it('prefers the mid of a two-sided quote', () => {
    const p = bsPrice(true, S, 350, 0.25, years)
    const raw = [row(350, 0.3, { c_Bid: fmt(p - 0.05), c_Ask: fmt(p + 0.05), c_Last: '9.99' })]
    const rows = parseNasdaqChain([{ expirygroup: 'December 18, 2026' }, ...raw], u)
    expect(rows[0][4]).toBeCloseTo(0.25, 2)
  })
})
