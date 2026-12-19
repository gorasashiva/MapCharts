import { describe, expect, it } from 'vitest'
import {
  atr5At, emptyImbalance, frontSnap, gexIdeas, gexPatterns, IMBALANCE_COOLDOWN_MS, imbalanceAlert, imbalanceOf, imbalanceStep,
  ideaAlert, resultAlert, scoreIdea, type Bar1m, type GexSnap,
} from './gexAlerts.ts'
import { parseConfig } from './config.ts'

const T0 = Date.UTC(2026, 11, 21, 8, 0)
const snap = (o: Partial<GexSnap> = {}): GexSnap => ({ expiry: '2026-12-22', ts: T0, spot: 4000, callGex: 100, putGex: 80, net: 20, hvl: 3990, cr: 4010, ps: 3950, ...o })
const bar = (i: number, o: number, h: number, l: number, c: number): Bar1m => ({ time: T0 + i * 60_000, open: o, high: h, low: l, close: c })
/** Flat 5m candles with a 2-point range, so ATR14 = 2. */
const fives = (n = 40): Bar1m[] => Array.from({ length: n }, (_, i) => ({ time: T0 - 3 * 3600_000 + i * 300_000, open: 4000, high: 4001, low: 3999, close: 4000 }))

describe('frontSnap', () => {
  it('takes the newest poll of the expiry that settles first', () => {
    const rows = [snap({ expiry: '2026-12-25', ts: T0 }), snap({ expiry: '2026-12-22', ts: T0 - 60_000, cr: 1 }), snap({ expiry: '2026-12-22', ts: T0, cr: 2 })]
    expect(frontSnap(rows, T0 + 1000)?.cr).toBe(2)
  })
  it('skips settled expiries and polls older than 10 minutes', () => {
    expect(frontSnap([snap({ expiry: '2026-12-21', ts: T0 })], Date.UTC(2026, 11, 21, 12, 1))).toBeNull()
    expect(frontSnap([snap({ ts: T0 })], T0 + 11 * 60_000)).toBeNull()
    expect(frontSnap([snap({ ts: T0 + 5000 })], T0)).toBeNull()
  })
})

describe('gexPatterns', () => {
  it('reject: from below, touches, closes below; breakDown: from above to below', () => {
    expect(gexPatterns(99, bar(0, 99, 100.5, 98, 99.5), 100)).toEqual(['reject'])
    expect(gexPatterns(101, bar(0, 101, 101, 99, 99.5), 100)).toEqual(['breakDown'])
    expect(gexPatterns(99, bar(0, 99, 99.9, 98, 99.5), 100)).toEqual([])
  })
})

describe('atr5At', () => {
  it('reads the last closed 5m candle before the one in progress', () => {
    const b = fives()
    expect(atr5At(b, T0 + 60_000)).toBeCloseTo(2)
    expect(atr5At(b.slice(0, 10), T0)).toBeNaN()
  })
})

describe('gexIdeas', () => {
  const s = snap({ ts: T0 - 30_000 })
  const at = () => s
  it('gold call-wall break-down, with the 15-minute debounce', () => {
    const bars = [bar(0, 4011, 4012, 4010.5, 4011), bar(1, 4011, 4011, 4008, 4009), bar(2, 4009, 4012, 4009, 4011), bar(3, 4011, 4011, 4008, 4008)]
    const hits: Record<string, number> = {}
    const ideas = gexIdeas('XAUTUSD', bars, fives(), at, -Infinity, hits)
    expect(ideas.map((i) => i.setup.id)).toEqual(['cr-break'])
    expect(ideas[0].entry).toBe(4009)
    expect(ideas[0].stop).toBeCloseTo(4011)
    expect(ideas[0].target).toBeCloseTo(4007)
    expect(hits['cr|breakDown']).toBe(T0 + 60_000)
  })
  it('BTC HVL rejection only in negative GEX, but every hit still starts the debounce', () => {
    const bars = [bar(0, 3989, 3989, 3988, 3989), bar(1, 3989, 3991, 3988, 3989)]
    const hits: Record<string, number> = {}
    expect(gexIdeas('BTCUSD', bars, fives(), at, -Infinity, hits)).toHaveLength(0)
    expect(hits['hvl|reject']).toBe(T0 + 60_000)
    expect(gexIdeas('BTCUSD', bars, fives(), () => ({ ...s, net: -5 }), -Infinity, {})).toHaveLength(1)
  })
  it('skips candles at or before sinceBar and ETH (no tested setup)', () => {
    const bars = [bar(0, 4011, 4012, 4010.5, 4011), bar(1, 4011, 4011, 4008, 4009)]
    expect(gexIdeas('XAUTUSD', bars, fives(), at, T0 + 60_000, {})).toHaveLength(0)
    expect(gexIdeas('ETHUSD', bars, fives(), at, -Infinity, {})).toHaveLength(0)
  })
})

describe('scoreIdea', () => {
  const idea = { barTime: T0, entry: 100, stop: 102, target: 98 }
  it('first touch wins; both in one candle is neither', () => {
    expect(scoreIdea(idea, [bar(1, 100, 101, 97.5, 98)]).result).toBe('win')
    expect(scoreIdea(idea, [bar(1, 100, 102.5, 99, 102)]).result).toBe('loss')
    expect(scoreIdea(idea, [bar(1, 100, 103, 97, 100)]).result).toBe('none')
  })
  it('is incomplete until 60 candles are in', () => {
    const quiet = Array.from({ length: 60 }, (_, i) => bar(i + 1, 100, 101, 99, 100.5))
    expect(scoreIdea(idea, quiet.slice(0, 30)).complete).toBe(false)
    expect(scoreIdea(idea, quiet)).toEqual({ result: 'none', exit: 100.5, complete: true })
  })
})

describe('imbalance', () => {
  it('reads either side at 2×', () => {
    expect(imbalanceOf({ callGex: 200, putGex: 100 }).side).toBe(1)
    expect(imbalanceOf({ callGex: 50, putGex: 100 })).toEqual({ side: -1, ratio: 2 })
    expect(imbalanceOf({ callGex: 150, putGex: 100 }).side).toBe(0)
  })
  it('fires once, re-arms under 1.6×, and waits 3 hours before the same side again', () => {
    let st = emptyImbalance()
    const step = (c: number, p: number, t: number) => {
      const r = imbalanceStep(st, { callGex: c, putGex: p }, t)
      st = r.state
      return r.fire
    }
    expect(step(250, 100, 0)).toBe(1)
    expect(step(260, 100, 60_000)).toBe(0) // still armed
    expect(step(180, 100, 120_000)).toBe(0) // between 1.6× and 2×: stays armed
    expect(step(220, 100, 180_000)).toBe(0)
    expect(step(150, 100, 240_000)).toBe(0) // under 1.6×: disarmed
    expect(st.armed).toBe(0)
    expect(step(220, 100, 300_000)).toBe(0) // back at 2× inside the cooldown
    expect(step(100, 300, 360_000)).toBe(-1) // the other side fires at once
    expect(step(150, 100, 420_000)).toBe(0)
    expect(step(250, 100, 300_000 + IMBALANCE_COOLDOWN_MS)).toBe(1)
  })
})

describe('messages and config', () => {
  it('idea, result and imbalance texts are plain and text-only', () => {
    const [i] = gexIdeas('XAUTUSD', [bar(0, 4011, 4012, 4010.5, 4011), bar(1, 4011, 4011, 4008, 4009)], fives(), () => snap(), -Infinity, {})
    const a = ideaAlert(i)
    expect(a.textOnly).toBe(true)
    expect(a.simple).toContain('SELL idea')
    expect(a.simple).toContain('below the call wall')
    expect(a.simple).toContain('4,007.00')
    const r = resultAlert(i, { result: 'win', exit: i.target }, T0 + 3600_000)
    expect(r.requires).toBe(a.key)
    expect(r.simple).toContain('Target hit')
    expect(r.simple).toContain('+2.00 pts')
    const m = imbalanceAlert('BTCUSD', -1, 2.4, snap(), T0)
    expect(m.simple).toContain('Puts are 2.4× calls')
  })
  it('parses the gex section', () => {
    expect(parseConfig({}).gex).toBeNull()
    expect(parseConfig({ gex: {} }).gex).toEqual({ ideas: ['XAUTUSD', 'BTCUSD'], imbalance: ['XAUTUSD', 'BTCUSD', 'ETHUSD'] })
    expect(() => parseConfig({ gex: { ideas: ['ETHUSD'] } })).toThrow(/ETHUSD/)
    expect(() => parseConfig({ gex: { ideas: [], imbalance: [] } })).toThrow()
  })
})
