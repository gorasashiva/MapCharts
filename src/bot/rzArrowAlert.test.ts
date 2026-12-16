import { describe, expect, it } from 'vitest'
import { rzArrowAlerts } from './detect.ts'
import { parseConfig, countWatchers } from './config.ts'
import { aggregateMtf, fSwing, rsiSmaArrows, rzArrowTrades, MTF_DEFAULTS, type MtfBar, type RzTf } from '../overlays/bulbArrowMtfModel.ts'

const M30 = 1_800_000
const H = 3_600_000

/** 30m candles: a seeded random walk with slow swings, so zones, arrows and bulbs all appear. */
function series(n: number, seed = 7): MtfBar[] {
  let s = seed
  const rnd = (): number => {
    s = (s * 1664525 + 1013904223) % 4294967296
    return s / 4294967296
  }
  const out: MtfBar[] = []
  let p = 3800
  const t0 = Date.UTC(2026, 8, 1)
  for (let i = 0; i < n; i++) {
    const o = p
    p += (rnd() - 0.5) * 8 + Math.sin(i / 25) * 2.5
    out.push({ time: t0 + i * M30, open: o, high: Math.max(o, p) + rnd() * 3, low: Math.min(o, p) - rnd() * 3, close: p })
  }
  return out
}

const tfsOf = (m30: MtfBar[]): RzTf[] => {
  const last = m30[m30.length - 1].time + M30
  return [
    { name: '30m', tfMs: M30, bars: m30 },
    { name: '1H', tfMs: H, bars: aggregateMtf(m30, 60).filter((b) => b.time + H <= last) },
  ]
}

describe('rzArrowTrades', () => {
  const m30 = series(1500)
  const tfs = tfsOf(m30)
  const trades = rzArrowTrades(tfs, m30, M30)

  it('finds both buys and sells on both timeframes', () => {
    expect(trades.some((t) => t.side === 1)).toBe(true)
    expect(trades.some((t) => t.side === -1)).toBe(true)
    expect(new Set(trades.map((t) => t.tf))).toEqual(new Set(['30m', '1H']))
  })

  it('each trade: RZ label candle, then a same-way arrow within 3 candles, stop = trigger extreme, exit after entry', () => {
    for (const t of trades) {
      const tf = tfs.find((x) => x.name === t.tf)!
      const bars = tf.bars
      const j = bars.findIndex((b) => b.time === t.rzTime)
      const k = bars.findIndex((b) => b.time === t.arrowTime)
      const rz = fSwing(bars, tf.tfMs, MTF_DEFAULTS.rzRsiLen, MTF_DEFAULTS.obLevel, MTF_DEFAULTS.osLevel)
      const arrows = rsiSmaArrows(bars, 14, 14)
      // the label candle is the zone's extreme so far, inside the zone that is still on at the arrow
      expect(rz[k].st).toBe(t.side === 1 ? 2 : 1)
      for (let m = j; m <= k; m++) expect(rz[m].st).toBe(rz[k].st)
      expect(t.side === 1 ? bars[j].low : bars[j].high).toBe(t.rzPrice)
      expect(t.stop).toBe(t.rzPrice)
      expect(k - j).toBeGreaterThanOrEqual(0)
      expect(k - j).toBeLessThanOrEqual(3)
      expect(arrows[k]).toBe(t.side)
      const win = bars.slice(j, k + 1)
      expect(t.stop).toBe(t.side === 1 ? Math.min(...win.map((b) => b.low)) : Math.max(...win.map((b) => b.high)))
      expect(t.entry).toBe(bars[k].close)
      expect(t.entryT).toBe(bars[k].time + tf.tfMs)
      if (t.exitT !== null) {
        expect(t.exitT).toBeGreaterThan(t.entryT)
        if (t.exitReason === 'stop') expect(t.exit).toBe(t.stop)
      }
    }
  })

  it('no look-ahead: trades found with history cut at any point match the full run up to that point', () => {
    for (const cut of [600, 777, 1000, 1234]) {
      const part = m30.slice(0, cut)
      const end = part[part.length - 1].time + M30
      const got = rzArrowTrades(tfsOf(part), part, M30)
      const want = trades.filter((t) => t.entryT <= end)
      expect(got.map((t) => [t.tf, t.side, t.arrowTime, t.entry, t.stop])).toEqual(want.map((t) => [t.tf, t.side, t.arrowTime, t.entry, t.stop]))
      // an exit already known at the cut is the same exit as in the full run
      for (const g of got) {
        if (g.exitT === null) continue
        const f = want.find((t) => t.tf === g.tf && t.arrowTime === g.arrowTime)!
        expect([g.exitT, g.exit, g.exitReason]).toEqual([f.exitT, f.exit, f.exitReason])
      }
    }
  })
})

describe('rzArrowAlerts', () => {
  const m30 = series(1500)
  const tfs = tfsOf(m30)
  const all = rzArrowAlerts('XAUTUSD', tfs, m30[0].time)

  it('posts entry and exit as text only, and an exit needs its entry', () => {
    const entries = all.filter((a) => !a.key.endsWith('|exit'))
    const exits = all.filter((a) => a.key.endsWith('|exit'))
    expect(entries.length).toBeGreaterThan(0)
    expect(exits.length).toBeGreaterThan(0)
    for (const a of all) expect(a.textOnly).toBe(true)
    for (const e of exits) expect(entries.map((a) => a.key)).toContain(e.requires)
    const buy = entries.find((a) => a.side === 1)!
    expect(buy.simple).toContain('BUY — RZ')
    expect(buy.simple).toContain('lowest low of the trigger')
    expect(buy.simple).toContain('first red bulb on 30m or 1H')
    const sell = entries.find((a) => a.side === -1)!
    expect(sell.simple).toContain('highest high of the trigger')
    expect(sell.simple).toContain('first green bulb on 30m or 1H')
  })

  it('returns only events that closed after `sinceClose`', () => {
    const cut = all[Math.floor(all.length / 2)].time
    const later = rzArrowAlerts('XAUTUSD', tfs, cut)
    expect(later.map((a) => a.key)).toEqual(all.filter((a) => a.time > cut).map((a) => a.key))
  })
})

describe('rzArrow config', () => {
  it('defaults to gold on 30m and 1H, smallest timeframe first', () => {
    const c = parseConfig({ rzArrow: {} })
    expect(c.rzArrow).toEqual({ symbols: ['XAUTUSD'], tfs: ['30m', '1h'] })
    expect(parseConfig({ rzArrow: { tfs: ['1h', '30m'] } }).rzArrow?.tfs).toEqual(['30m', '1h'])
    expect(countWatchers({ ...c, symbols: [], bulbMtf: null })).toBe(1)
    expect(() => parseConfig({ rzArrow: { tfs: ['3h'] } })).toThrow(/3h/)
    expect(parseConfig({}).rzArrow).toBeNull()
  })
})
