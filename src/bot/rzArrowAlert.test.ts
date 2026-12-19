import { describe, expect, it } from 'vitest'
import { rzArrowAlerts, rzArrowLiveStops, type RzOpenTrade } from './detect.ts'
import { parseConfig, countWatchers } from './config.ts'
import { aggregateMtf, fSwing, rsiSmaArrows, rzArrowTrades, rzSnapshots, MTF_DEFAULTS, type MtfBar, type RzTf } from '../overlays/bulbArrowMtfModel.ts'

const M30 = 1_800_000
const H = 3_600_000

/** 30m candles: a seeded random walk with swings, so 4H / 3H zones, 30m / 1H arrows and bulbs all appear. */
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
    p += (rnd() - 0.5) * 10 + Math.sin(i / 40) * 3
    out.push({ time: t0 + i * M30, open: o, high: Math.max(o, p) + rnd() * 3, low: Math.min(o, p) - rnd() * 3, close: p })
  }
  return out
}

/** Closed candles of every timeframe at the close of the last 30m candle. */
function frames(m30: MtfBar[]): { h4: RzTf; h3: RzTf; h1: RzTf; m: RzTf } {
  const end = m30[m30.length - 1].time + M30
  const agg = (min: number): MtfBar[] => aggregateMtf(m30, min).filter((b) => b.time + min * 60_000 <= end)
  return {
    h4: { name: '4H', tfMs: 4 * H, bars: agg(240) },
    h3: { name: '3H', tfMs: 3 * H, bars: agg(180) },
    h1: { name: '1H', tfMs: H, bars: agg(60) },
    m: { name: '30m', tfMs: M30, bars: m30 },
  }
}

const run = (m30: MtfBar[]) => {
  const f = frames(m30)
  return rzArrowTrades([f.h4, f.h3], [f.m, f.h1], [f.m, f.h1], f.m)
}

/** The 4H / 3H RZ as the chart shows it at a 30m close: closed candles plus the forming one, from 30m candles. */
function zoneAt(m30: MtfBar[], tfMin: number, close: number): { st: number; price: number } {
  const upTo = m30.filter((b) => b.time + M30 <= close)
  const bars = aggregateMtf(upTo, tfMin)
  const sw = fSwing(bars, tfMin * 60_000, MTF_DEFAULTS.rzRsiLen, MTF_DEFAULTS.obLevel, MTF_DEFAULTS.osLevel)
  const last = sw[sw.length - 1]
  return { st: last.st, price: last.st === 1 ? last.hh : last.ll }
}

describe('rzSnapshots', () => {
  it('equals a full recomputation (closed candles + forming one) at every 30m close', () => {
    const m30 = series(900, 3)
    const f = frames(m30)
    for (const [htf, min] of [[f.h4, 240], [f.h3, 180], [f.h1, 60]] as const) {
      const snaps = rzSnapshots(htf, f.m, MTF_DEFAULTS)
      expect(snaps.length).toBe(m30.length)
      for (let i = 0; i < m30.length; i++) {
        const close = m30[i].time + M30
        const bars = aggregateMtf(m30.slice(0, i + 1), min)
        const sw = fSwing(bars, min * 60_000, MTF_DEFAULTS.rzRsiLen, MTF_DEFAULTS.obLevel, MTF_DEFAULTS.osLevel)
        const last = sw[sw.length - 1]
        let start = sw.length - 1
        while (last.st && start > 0 && sw[start - 1].st === last.st) start--
        const want = { t: close, st: last.st, phase: last.st ? bars[start].time : NaN, price: last.st === 1 ? last.hh : last.st === 2 ? last.ll : NaN }
        const got = snaps[i]
        expect({ t: got.t, st: got.st, phase: got.phase, price: got.price }).toEqual(want)
      }
    }
  })
})

describe('rzArrowTrades (4H / 3H RZ + 30m / 1H arrow)', () => {
  const m30 = series(2400)
  const f = frames(m30)
  const trades = run(m30)

  it('finds buys and sells, on 30m and on 1H, from 4H and from 3H labels', () => {
    expect(trades.some((t) => t.side === 1)).toBe(true)
    expect(trades.some((t) => t.side === -1)).toBe(true)
    expect(new Set(trades.map((t) => t.tf))).toEqual(new Set(['30m', '1H']))
    const rz = new Set(trades.flatMap((t) => t.rzTfs))
    expect(rz.has('4H') && rz.has('3H')).toBe(true)
    expect(trades.some((t) => t.after === 0)).toBe(true) // the arrow on the very candle the label sits on
    expect(trades.some((t) => t.after > 0)).toBe(true) // label first
    expect(trades.some((t) => t.after < 0)).toBe(true) // arrow first
  })

  it('arrow first: the label appears on the entry candle, no opposite arrow from the arrow to the entry', () => {
    const first = trades.filter((t) => t.after < 0)
    for (const t of first) {
      const atf = t.tf === '30m' ? f.m : f.h1
      const arrows = rsiSmaArrows(atf.bars, 14, 14)
      const a = atf.bars.findIndex((b) => b.time === t.arrowTime)
      const k = atf.bars.findIndex((b) => b.time + atf.tfMs === t.entryT)
      expect(k - a).toBe(-t.after)
      expect(k - a).toBeLessThanOrEqual(3)
      for (let m = a + 1; m <= k; m++) expect(arrows[m]).not.toBe(-t.side)
      expect(arrows[k]).not.toBe(t.side)
      expect(t.rzT).toBe(t.entryT) // the label was placed (or moved) on the entry candle
      // and it was not on yet (or sat elsewhere) at the previous close
      t.rzTfs.forEach((name, i) => {
        const before = zoneAt(m30, name === '4H' ? 240 : 180, t.entryT - atf.tfMs)
        expect(before.st === (t.side === 1 ? 2 : 1) && before.price === t.rzPrices[i]).toBe(false)
      })
    }
  })

  it('each trade: the higher-timeframe zone is on at the entry, arrow the same way within 3 candles, stop at the swing', () => {
    for (const t of trades) {
      const atf = t.tf === '30m' ? f.m : f.h1
      const a = atf.bars.findIndex((b) => b.time === t.arrowTime)
      expect(rsiSmaArrows(atf.bars, 14, 14)[a]).toBe(t.side)
      expect(Math.abs(t.after)).toBeLessThanOrEqual(3)
      const k = atf.bars.findIndex((b) => b.time + atf.tfMs === t.entryT)
      expect(k).toBe(t.after >= 0 ? a : a - t.after)
      expect(t.entry).toBe(atf.bars[k].close)
      t.rzTfs.forEach((name, i) => {
        const z = zoneAt(m30, name === '4H' ? 240 : 180, t.entryT)
        expect(z.st).toBe(t.side === 1 ? 2 : 1)
        expect(z.price).toBe(t.rzPrices[i])
      })
      // the stop is at or beyond every matched RZ price, and on the right side of the entry
      for (const p of t.rzPrices) expect(t.side === 1 ? t.stop <= p : t.stop >= p).toBe(true)
      expect(t.side === 1 ? t.stop < t.entry : t.stop > t.entry).toBe(true)
      if (t.exitT !== null) {
        expect(t.exitT).toBeGreaterThan(t.entryT)
        if (t.exitReason === 'stop') expect(t.exit).toBe(t.stop)
      }
    }
  })

  it('no look-ahead: with history cut at any 30m close, the trades so far are the same', () => {
    for (const cut of [900, 1111, 1500, 2001]) {
      const part = m30.slice(0, cut)
      const end = part[part.length - 1].time + M30
      const got = run(part)
      const want = trades.filter((t) => t.entryT <= end)
      const sig = (t: (typeof trades)[number]) => [t.tf, t.side, t.arrowTime, t.entryT, t.rzTfs.join('+'), t.entry, t.stop]
      expect(got.map(sig)).toEqual(want.map(sig))
      for (const g of got) {
        if (g.exitT === null) continue
        const w = want.find((t) => t.tf === g.tf && t.entryT === g.entryT && t.side === g.side)!
        expect([g.exitT, g.exit, g.exitReason]).toEqual([w.exitT, w.exit, w.exitReason])
      }
    }
  })
})

describe('rzArrowAlerts', () => {
  const m30 = series(2400)
  const f = frames(m30)
  const alerts = (since: number) => rzArrowAlerts('XAUTUSD', [f.h4, f.h3], [f.m, f.h1], [f.m, f.h1], f.m, since)
  const all = alerts(m30[0].time)

  it('posts entries and exits as text, 30m and 1H separately, and an exit needs its entry', () => {
    const entries = all.filter((a) => !a.key.endsWith('|exit'))
    const exits = all.filter((a) => a.key.endsWith('|exit'))
    expect(entries.length).toBeGreaterThan(0)
    expect(exits.length).toBeGreaterThan(0)
    expect(new Set(entries.map((a) => a.tf))).toEqual(new Set(['30m', '1H']))
    for (const a of all) expect(a.textOnly).toBe(true)
    for (const e of exits) expect(entries.map((a) => a.key)).toContain(e.requires)
    const buy = entries.find((a) => a.side === 1)!
    expect(buy.simple).toMatch(/BUY — RZ (4H|3H)/)
    expect(buy.simple).toContain('RZ swing low')
    expect(buy.simple).toContain('first red bulb on 30m or 1H')
    const sell = entries.find((a) => a.side === -1)!
    expect(sell.simple).toContain('RZ swing high')
    expect(sell.simple).toContain('first green bulb on 30m or 1H')
  })

  it('returns only events that closed after `sinceClose`', () => {
    const cut = all[Math.floor(all.length / 2)].time
    expect(alerts(cut).map((a) => a.key)).toEqual(all.filter((a) => a.time > cut).map((a) => a.key))
  })
})

describe('rzArrow pairing: 1H / 2H RZ → 30m arrow + 30m exit, 3H / 4H RZ → 1H arrow + 1H exit', () => {
  const m30 = series(2400)
  const f = frames(m30)
  const h2: RzTf = { name: '2H', tfMs: 2 * H, bars: aggregateMtf(m30, 120).filter((b) => b.time + 2 * H <= m30[m30.length - 1].time + M30) }
  const low = rzArrowAlerts('XAUTUSD', [h2, f.h1], [f.m], [f.m], f.m, m30[0].time)
  const high = rzArrowAlerts('XAUTUSD', [f.h4, f.h3], [f.h1], [f.h1], f.m, m30[0].time)

  it('each pairing posts on its own arrow timeframe and names its own exit bulbs', () => {
    expect(low.length).toBeGreaterThan(0)
    expect(high.length).toBeGreaterThan(0)
    for (const a of low) expect(a.tf).toBe('30m')
    for (const a of high) expect(a.tf).toBe('1H')
    for (const a of low.filter((x) => !x.requires)) {
      expect(a.simple).toMatch(/RZ (2H|1H)/)
      expect(a.simple).toMatch(/first (red|green) bulb on 30m\n/)
    }
    for (const a of high.filter((x) => !x.requires)) {
      expect(a.simple).toMatch(/RZ (4H|3H)/)
      expect(a.simple).toMatch(/first (red|green) bulb on 1H\n/)
    }
    // exits come from the setup's own bulb timeframe
    for (const a of low.filter((x) => x.requires && x.simple.includes('bulb on'))) expect(a.simple).toContain('bulb on 30m')
    for (const a of high.filter((x) => x.requires && x.simple.includes('bulb on'))) expect(a.simple).toContain('bulb on 1H')
    // no key is shared between the two pairings
    const keys = new Set(low.map((a) => a.key))
    for (const a of high) expect(keys.has(a.key)).toBe(false)
  })
})

describe('rzArrow 15m alone: RZ, arrow and exit all on 15m', () => {
  it('posts from a 15m RZ label and a 15m arrow, the same candle included', () => {
    const m30 = series(2400)
    const m15: RzTf = { name: '15m', tfMs: M30 / 2, bars: m30.flatMap((b) => [
      { time: b.time, open: b.open, high: Math.max(b.open, (b.open + b.close) / 2) + (b.high - Math.max(b.open, b.close)) / 2, low: Math.min(b.open, (b.open + b.close) / 2), close: (b.open + b.close) / 2 },
      { time: b.time + M30 / 2, open: (b.open + b.close) / 2, high: b.high, low: b.low, close: b.close },
    ]) }
    const trades = rzArrowTrades([m15], [m15], [m15], m15)
    expect(trades.length).toBeGreaterThan(0)
    expect(trades.some((t) => t.after === 0)).toBe(true)
    for (const t of trades) {
      expect(t.tf).toBe('15m')
      expect(t.rzTfs).toEqual(['15m'])
      expect(Math.abs(t.after)).toBeLessThanOrEqual(3)
      expect(t.entryT % (M30 / 2)).toBe(0)
    }
    const alerts = rzArrowAlerts('XAUTUSD', [m15], [m15], [m15], m15, m15.bars[0].time)
    const entry = alerts.find((a) => !a.requires)!
    expect(entry.simple).toMatch(/RZ 15m · 15m (up|down) arrow/)
    expect(entry.simple).toMatch(/first (red|green) bulb on 15m\n/)
  })
})

describe('re-entry after a stop and live stop alerts', () => {
  const m30 = series(2400)
  const f = frames(m30)
  const trades = run(m30)

  it('a zone gives a new trade only after its last trade was stopped out, from the stop candle on', () => {
    const re = trades.filter((t) => t.reentry)
    expect(re.length).toBeGreaterThan(0)
    for (const t of re) {
      const prev = trades.filter((p) => p.tf === t.tf && p.side === t.side && p.entryT < t.entryT && p.rzTfs.some((z) => t.rzTfs.includes(z)))
      expect(prev.some((p) => p.exitReason === 'stop' && (p.exitT as number) <= t.entryT)).toBe(true)
    }
  })

  it('re-entry messages say so', () => {
    const all = rzArrowAlerts('XAUTUSD', [f.h4, f.h3], [f.m, f.h1], [f.m, f.h1], f.m, m30[0].time)
    const re = all.filter((a) => !a.requires && a.simple.includes('Re-entry'))
    expect(re.length).toBe(trades.filter((t) => t.reentry).length)
  })

  it('open trades are reported, and their stop fires on the live candle as soon as price reaches it', () => {
    const open: RzOpenTrade[] = []
    rzArrowAlerts('XAUTUSD', [f.h4, f.h3], [f.m, f.h1], [f.m, f.h1], f.m, m30[0].time, open)
    expect(open.length).toBe(trades.filter((t) => t.exitT === null).length)
    const buy: RzOpenTrade = { key: 'rzarrow|XAUTUSD|30m|1|1000', symbol: 'XAUTUSD', tf: '30m', side: 1, entry: 110, entryT: 1000, stop: 100, rzTfs: ['2H'] }
    const sell: RzOpenTrade = { ...buy, key: 'rzarrow|XAUTUSD|30m|-1|1000', side: -1, entry: 90, stop: 100 }
    const c = (low: number, high: number, time = 1000) => ({ time, open: 105, high, low, close: 105, volume: 0 })
    expect(rzArrowLiveStops([buy], c(100.5, 106), 5000)).toEqual([])
    const hit = rzArrowLiveStops([buy], c(99.9, 106), 5000)
    expect(hit.map((a) => [a.key, a.requires, a.textOnly])).toEqual([[`${buy.key}|exit`, buy.key, true]])
    expect(hit[0].simple).toContain('stop hit')
    expect(hit[0].simple).toContain('−10.00')
    expect(rzArrowLiveStops([buy], c(99.9, 106, 900), 5000)).toEqual([]) // a candle from before the entry
    expect(rzArrowLiveStops([sell], c(95, 100), 5000).map((a) => a.key)).toEqual([`${sell.key}|exit`])
    expect(rzArrowLiveStops([sell], c(95, 99.9), 5000)).toEqual([])
  })
})

describe('rzArrow config', () => {
  it('defaults to gold: 1H / 2H RZ with 30m arrows, 4H / 3H / 1H RZ with 1H arrows, 4H RZ with 4H arrows', () => {
    const c = parseConfig({ rzArrow: {} })
    expect(c.rzArrow).toEqual({
      symbols: ['XAUTUSD'],
      setups: [
        { htfs: ['2h', '1h'], tf: '30m', exitTf: '30m', rearm: false },
        { htfs: ['4h', '3h', '1h'], tf: '1h', exitTf: '1h', rearm: true },
        { htfs: ['4h'], tf: '4h', exitTf: '4h', rearm: true },
      ],
    })
    expect(parseConfig({ rzArrow: { setups: [{ htfs: ['3h', '4h'], tf: '1h' }] } }).rzArrow?.setups).toEqual([{ htfs: ['4h', '3h'], tf: '1h', exitTf: '1h', rearm: false }])
    expect(countWatchers({ ...c, symbols: [], bulbMtf: null })).toBe(1)
    expect(() => parseConfig({ rzArrow: { setups: [{ htfs: ['4h'], tf: '3h' }] } })).toThrow(/3h/)
    expect(() => parseConfig({ rzArrow: { setups: [{ htfs: ['4h'], tf: '1h' }, { htfs: ['3h'], tf: '1h' }] } })).toThrow(/own arrow timeframe/)
    expect(() => parseConfig({ indibot: [{ tf: '3h' }] })).toThrow(/3h/)
    expect(parseConfig({}).rzArrow).toBeNull()
  })
})
