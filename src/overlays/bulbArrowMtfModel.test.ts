import { describe, expect, it } from 'vitest'
import { aggregateMtf, computeBulbArrowMtf, fSwing, htfUpTo, mergeLive, securityIndex, type MtfBar, type MtfSlot } from './bulbArrowMtfModel'

const M15 = 900_000
const H = 3_600_000

function series(days: number, seed = 11): MtfBar[] {
  let s = seed
  const rnd = (): number => {
    s = (s * 1664525 + 1013904223) % 4294967296
    return s / 4294967296
  }
  const start = Date.UTC(2026, 5, 1)
  const out: MtfBar[] = []
  let p = 4000
  for (let i = 0; i < days * 96; i++) {
    const o = p
    p = p + Math.sin(i / 120) * 1.5 + (rnd() - 0.5) * 6
    out.push({ time: start + i * M15, open: o, high: Math.max(o, p) + rnd() * 2, low: Math.min(o, p) - rnd() * 2, close: p })
  }
  return out
}

const slot = (name: string, min: number, bars: MtfBar[], width = 1): MtfSlot => ({ name, tfMs: min * 60_000, bars: aggregateMtf(bars, min), ok: true, bulb: true, rz: true, width })

describe('fSwing (Pine f_swing)', () => {
  it('starts a top phase at RSI ≥ OB and trails the high with the HTF bar mid-time', () => {
    const bars: MtfBar[] = []
    for (let i = 0; i < 30; i++) bars.push({ time: i * H, open: 100 + i, high: 101 + i, low: 99 + i, close: 100.5 + i }) // steady rise
    const sw = fSwing(bars, H, 7, 65, 35)
    const last = sw[sw.length - 1]
    expect(last.st).toBe(1)
    expect(last.hh).toBe(bars[29].high)
    expect(last.hhT).toBe(bars[29].time + H / 2)
    expect(Number.isNaN(last.ll)).toBe(true)
  })
})

describe('securityIndex (request.security)', () => {
  const chart = series(3)
  const htf = aggregateMtf(chart, 240)
  it('lookahead off: a closed chart bar sees the last HTF bar closed by its close; the live bar sees the forming one', () => {
    const idx = securityIndex(chart, M15, htf, 4 * H, false)
    expect(idx[15]).toBe(0) // the 15m bar that closes the first 4H bar sees it
    expect(idx[14]).toBe(-1)
    expect(idx[chart.length - 1]).toBe(htf.length - 1)
  })
  it('confirmed only: a chart bar sees the HTF bar closed before it opened', () => {
    const idx = securityIndex(chart, M15, htf, 4 * H, true)
    expect(idx[15]).toBe(-1)
    expect(idx[16]).toBe(0)
  })
})

describe('computeBulbArrowMtf', () => {
  const chart = series(40)
  const slots = [slot('4H', 240, chart, 3), slot('3H', 180, chart, 2), slot('2H', 120, chart, 2), slot('1H', 60, chart, 1)]
  const r = computeBulbArrowMtf(chart, M15, slots, { maxLevels: 5 })

  it('keeps at most maxLevels per side, per timeframe, per type', () => {
    for (const tf of ['4H', '3H', '2H', '1H'])
      for (const isRZ of [false, true])
        for (const isHigh of [false, true]) expect(r.levels.filter((l) => l.tf === tf && l.isRZ === isRZ && l.isHigh === isHigh).length).toBeLessThanOrEqual(5)
    expect(r.levels.length).toBeGreaterThan(10)
  })

  it('marks a level broken only by a close beyond it', () => {
    for (const lv of r.levels) {
      if (lv.brokenAt === null) continue
      const bar = chart.find((b) => b.time === lv.brokenAt)!
      expect(lv.isHigh ? bar.close > lv.price : bar.close < lv.price).toBe(true)
    }
  })

  it('RZ legs point to an opposite-side level', () => {
    for (const lv of r.levels.filter((l) => l.isRZ && l.legP !== null)) expect(lv.isHigh ? lv.legP! < lv.price : lv.legP! > lv.price).toBe(true)
  })

  it('table rows follow the slots with the bulb RSI', () => {
    expect(r.rows.map((x) => x.name)).toEqual(['4H', '3H', '2H', '1H'])
    for (const row of r.rows) expect(Number.isFinite(row.rsi)).toBe(true)
  })

  it('skips a timeframe below the chart timeframe', () => {
    const r2 = computeBulbArrowMtf(chart, M15, [{ ...slots[0], ok: false }], {})
    expect(r2.levels.length).toBe(0)
    expect(r2.rows[0].ok).toBe(false)
  })
})

describe('mergeLive', () => {
  it('updates the forming HTF bar from chart candles without touching the cached bars', () => {
    const chart = series(2)
    const htf = aggregateMtf(chart.slice(0, 100), 240) // fetched before the last chart candles
    const before = JSON.stringify(htf)
    const merged = mergeLive(htf, chart, 4 * H)
    expect(JSON.stringify(htf)).toBe(before)
    expect(merged).toEqual(aggregateMtf(chart, 240))
  })
})

describe('htfUpTo (bar replay)', () => {
  it('never lets the replay cursor see an HTF candle past it', () => {
    const all = series(20)
    const h4All = aggregateMtf(all, 240) // what the feed returns: everything up to now
    for (const cut of [400, 401, 415, 416, 1000]) {
      const chart = all.slice(0, cut) // chart candles end at the replay cursor
      const got = htfUpTo(h4All, chart, M15, 4 * H, true)
      const want = aggregateMtf(chart, 240) // the 4H candles as they stood at the cursor
      expect(got).toEqual(want)
      const lastClose = chart[chart.length - 1].time + M15
      expect(got.every((b) => b.time < lastClose)).toBe(true)
      expect(Math.max(...got.map((b) => b.high))).toBe(Math.max(...chart.map((b) => b.high)))
    }
  })

  it('live: keeps the feed candles and widens the forming one with chart ticks', () => {
    const all = series(5)
    const h4 = aggregateMtf(all, 240)
    const got = htfUpTo(h4, all.slice(-8), M15, 4 * H, false)
    expect(got).toEqual(h4)
  })
})
