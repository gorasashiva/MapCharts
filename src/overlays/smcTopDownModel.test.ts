import { describe, expect, it } from 'vitest'
import { computeSmcTopDown, isWeekend, type SmcBar } from './smcTopDownModel'

const MIN = 60_000
const T0 = Date.UTC(2026, 9, 6, 14) // Tuesday 14:00 UTC (10:00 New York)

/** Bars walking a close path; each opens at the previous close and spans ±0.5 around its body. */
function path(closes: number[], start = T0, step = 5 * MIN): SmcBar[] {
  return closes.map((c, i) => {
    const o = i ? closes[i - 1] : c
    return { time: start + i * step, open: o, high: Math.max(o, c) + 0.5, low: Math.min(o, c) - 0.5, close: c }
  })
}
const ramp = (from: number, to: number): number[] => {
  const out: number[] = []
  const s = Math.sign(to - from)
  for (let p = from + s; s > 0 ? p <= to : p >= to; p += s) out.push(p)
  return out
}
const noHtf = { htf1Min: 0, htf2Min: 0, biasMode: 0 }

describe('SMC structure', () => {
  // up 10, down 5, up 10, down 5, up 10, then a 20-point drop through the last higher low
  const closes = [100, ...ramp(100, 110), ...ramp(110, 105), ...ramp(105, 115), ...ramp(115, 110), ...ramp(110, 120), ...ramp(120, 100)]
  const r = computeSmcTopDown(path(closes), { swingLen: 3, internalLen: 2, ...noHtf })

  it('labels swings HH / HL and confirms them swingLen bars later', () => {
    expect(r.swings.map((s) => s.label)).toEqual(['H', 'L', 'HH', 'HL', 'HH'])
    for (const s of r.swings) expect(s.confirmIdx - s.idx).toBe(3)
  })

  it('BOS while the trend continues, CHoCH when the last higher low breaks on a close', () => {
    const sw = r.breaks.filter((e) => !e.internal).map((e) => `${e.kind}${e.dir > 0 ? '+' : '-'}@${e.level}`)
    expect(sw).toEqual(['BOS+@110.5', 'BOS+@115.5', 'CHoCH-@109.5'])
    const ch = r.breaks.find((e) => !e.internal && e.kind === 'CHoCH')!
    expect(closes[ch.idx]).toBeLessThan(109.5)
    expect(closes[ch.idx - 1]).toBeGreaterThanOrEqual(109.5)
    expect(r.trend[r.trend.length - 1]).toBe(-1)
  })
})

describe('sweeps and equal highs', () => {
  it('a wick through a swing high that closes back below is a sweep, not a break', () => {
    const bars = path([100, ...ramp(100, 110), ...ramp(110, 104), 109])
    // wick to 112 (above the 110.5 high), close 109
    bars.push({ time: bars[bars.length - 1].time + 5 * MIN, open: 109, high: 112, low: 108.5, close: 109 })
    bars.push(...path([109, 108, 107], bars[bars.length - 1].time).slice(1))
    const r = computeSmcTopDown(bars, { swingLen: 3, internalLen: 3, ...noHtf })
    const sw = r.sweeps.filter((s) => s.source === 'swing')
    expect(sw).toHaveLength(1)
    expect(sw[0]).toMatchObject({ dir: -1, level: 110.5, extreme: 112 })
    expect(r.breaks.filter((e) => !e.internal && e.dir === 1 && e.level === 110.5)).toHaveLength(0)
  })

  it('two highs within tolerance form an EQH pool that is taken when price trades through', () => {
    const closes = [100, ...ramp(100, 110), ...ramp(110, 105), ...ramp(105, 110), ...ramp(110, 105), ...ramp(105, 115)]
    const r = computeSmcTopDown(path(closes), { swingLen: 3, internalLen: 2, eqAtr: 0.2, ...noHtf })
    const eqh = r.eqPools.filter((p) => p.high)
    expect(eqh).toHaveLength(1)
    expect(eqh[0].level).toBe(110.5)
    expect(eqh[0].takenIdx).not.toBeNull()
    expect(closes[eqh[0].takenIdx as number]).toBeGreaterThan(110)
  })
})

describe('3-candle FVG', () => {
  const base = path([100, 100, 100, 100])
  const t = base[3].time
  const bar = (k: number, o: number, h: number, l: number, c: number): SmcBar => ({ time: t + k * 5 * MIN, open: o, high: h, low: l, close: c })
  it('counts a bullish gap only when all three candles are green', () => {
    const three = [...base, bar(1, 100, 101, 99.8, 100.9), bar(2, 100.9, 104, 100.8, 103.8), bar(3, 103.8, 105, 102, 104.5)]
    const r3 = computeSmcTopDown(three, { ...noHtf, fvg3c: true })
    expect(r3.fvgs).toHaveLength(1)
    expect(r3.fvgs[0]).toMatchObject({ dir: 1, bottom: 101, top: 102 })
    // same gap but the third candle is red: rejected in 3C mode, kept otherwise
    const mixed = [...base, bar(1, 100, 101, 99.8, 100.9), bar(2, 100.9, 104, 100.8, 103.8), bar(3, 104.8, 105, 102, 104.5)]
    expect(computeSmcTopDown(mixed, { ...noHtf, fvg3c: true }).fvgs).toHaveLength(0)
    expect(computeSmcTopDown(mixed, { ...noHtf, fvg3c: false }).fvgs.filter((f) => f.bottom === 101 && f.top === 102)).toHaveLength(1)
  })
})

describe('weekends and HTF bias', () => {
  it('Fri 17:00 – Sun 18:00 New York is excluded; Saturday / Sunday UTC mode too', () => {
    expect(isWeekend(Date.UTC(2026, 9, 9, 20, 59), 0)).toBe(false) // Fri 16:59 NY (EDT)
    expect(isWeekend(Date.UTC(2026, 9, 9, 21, 0), 0)).toBe(true) // Fri 17:00 NY
    expect(isWeekend(Date.UTC(2026, 9, 11, 21, 59), 0)).toBe(true) // Sun 17:59 NY
    expect(isWeekend(Date.UTC(2026, 9, 11, 22, 0), 0)).toBe(false) // Sun 18:00 NY
    expect(isWeekend(Date.UTC(2026, 9, 10, 12), 1)).toBe(true) // Saturday UTC
    expect(isWeekend(Date.UTC(2026, 9, 9, 22), 1)).toBe(false) // Friday 22:00 UTC
  })

  it('weekend bars get no structure events', () => {
    const fri = Date.UTC(2026, 9, 9, 18) // Fri 14:00 NY
    const closes = [100, ...ramp(100, 110), ...ramp(110, 105), ...ramp(105, 109)]
    const bars = path(closes, fri - closes.length * 5 * MIN)
    // wild weekend bars that would otherwise break structure both ways
    const wk = path([109, 90, 80, 120, 130], Date.UTC(2026, 9, 10, 12), 60 * MIN)
    const r = computeSmcTopDown([...bars, ...wk], { swingLen: 3, internalLen: 2, ...noHtf })
    for (let i = bars.length; i < bars.length + wk.length; i++) expect(r.weekend[i]).toBe(1)
    expect(r.breaks.filter((e) => e.idx >= bars.length)).toHaveLength(0)
    expect(r.sweeps.filter((e) => e.idx >= bars.length)).toHaveLength(0)
  })

  it('HTF bias only uses completed HTF bars (no look-ahead)', () => {
    const closes = [100, ...ramp(100, 130), ...ramp(130, 115), ...ramp(115, 140), ...ramp(140, 125), ...ramp(125, 150)]
    const bars = path(closes, T0, 15 * MIN)
    const o = { swingLen: 2, internalLen: 2, htfSwingLen: 2, htf1Min: 60, htf2Min: 0, biasMode: 1 }
    const full = computeSmcTopDown(bars, o)
    const cut = 90
    const part = computeSmcTopDown(bars.slice(0, cut), o)
    for (let i = 0; i < cut; i++) expect(part.htf[0].bias[i]).toBe(full.htf[0].bias[i])
    expect(full.htf[0].bias[bars.length - 1]).toBe(1)
  })

  it('trades do not change when later bars are added (no look-ahead in setups)', () => {
    let x = 2000
    let seed = 7
    const rnd = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5
    const closes: number[] = []
    for (let i = 0; i < 3000; i++) closes.push((x += rnd() * 3 + Math.sin(i / 60) * 0.6))
    const bars = path(closes)
    const o = { swingLen: 5, internalLen: 2, htf1Min: 60, htf2Min: 15, biasMode: 1, requireSweep: true, weekend: 2 }
    const all = computeSmcTopDown(bars, o).trades.filter((t) => t.exitIdx !== null && t.exitIdx < 2000)
    const head = computeSmcTopDown(bars.slice(0, 2000), o).trades.filter((t) => t.exitIdx !== null)
    expect(all.length).toBeGreaterThan(0)
    expect(head.map((t) => [t.entryIdx, t.entry, t.exitIdx])).toEqual(all.map((t) => [t.entryIdx, t.entry, t.exitIdx]))
    for (const t of all) {
      expect(t.dir * (t.entry - t.stop)).toBeGreaterThan(0)
      expect(t.dir * (t.target - t.entry)).toBeGreaterThan(0)
      expect(t.entryIdx).toBeGreaterThan(t.breakIdx)
    }
  })
})
