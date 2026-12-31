import { describe, expect, it } from 'vitest'
import type { Candle } from '../core/types'
import { ALIVE_DEAD_DEFAULTS, DEADLINE_DEFAULTS, FIRE_DEFAULTS, aliveDeadOnChart, computeAliveDead, computeDeadLine, computeFire, deadLineOnChart, fireOnChart, lastBarOpen, mapToTimeframe } from './jkFireDeadlineModel'

/** Deterministic wavy series: a few up and down swings so MACD / PPO cross several times. */
function wave(n: number, t0 = 0, step = 60_000): Candle[] {
  const out: Candle[] = []
  let prev = 100
  for (let i = 0; i < n; i++) {
    const close = 100 + 8 * Math.sin(i / 9) + 3 * Math.sin(i / 2.3) + i * 0.02
    out.push({ time: t0 + i * step, open: prev, high: Math.max(prev, close) + 0.6, low: Math.min(prev, close) - 0.6, close, volume: 1 })
    prev = close
  }
  return out
}

describe('Alive / Dead MACD', () => {
  const c = wave(300)
  const r = computeAliveDead(c, ALIVE_DEAD_DEFAULTS)

  it('fires alternating ALIVE / DEAD signals after the MACD warm-up', () => {
    const sigs = r.alive.map((a, i) => (a ? 1 : r.dead[i] ? -1 : 0)).filter((v) => v !== 0)
    expect(sigs.length).toBeGreaterThan(4)
    for (let k = 1; k < sigs.length; k++) expect(sigs[k]).toBe(-sigs[k - 1])
    expect(r.alive.slice(0, 33).some(Boolean) || r.dead.slice(0, 33).some(Boolean)).toBe(false)
  })

  it('levels sit on the signal close: TP above / SL below for a buy, the reverse for a sell', () => {
    const i = r.alive.indexOf(true)
    expect(r.entry[i]).toBe(c[i].close)
    expect(r.tp1[i]!).toBeGreaterThan(c[i].close)
    expect(r.tp3[i]!).toBeGreaterThan(r.tp2[i]!)
    expect(r.sl[i]!).toBeLessThan(c[i].close)
    expect(r.color[i]).toBe(1)
    const j = r.dead.indexOf(true)
    expect(r.tp1[j]!).toBeLessThan(c[j].close)
    expect(r.sl[j]!).toBeGreaterThan(c[j].close)
    expect(r.color[j]).toBe(-1)
  })

  it('waits for the candle to close: no signal on a forming last bar', () => {
    const i = r.alive.indexOf(true)
    const live = computeAliveDead(c.slice(0, i + 1), ALIVE_DEAD_DEFAULTS, true)
    expect(live.alive[i]).toBe(false)
    expect(computeAliveDead(c.slice(0, i + 1), { ...ALIVE_DEAD_DEFAULTS, wait: false }, true).alive[i]).toBe(true)
  })
})

describe('Fire', () => {
  it('is 2 * (EMA8 - EMA21) / hlc3, grey while rising', () => {
    const c = wave(120)
    const r = computeFire(c, FIRE_DEFAULTS)
    expect(r.osc[19]).toBeNull()
    expect(r.osc[20]).not.toBeNull()
    for (let i = 21; i < c.length; i++) expect(r.rising[i]).toBe(r.osc[i]! > r.osc[i - 1]!)
    // flat price → oscillator 0
    const flat = Array.from({ length: 40 }, (_, i) => ({ time: i, open: 50, high: 50, low: 50, close: 50, volume: 1 }))
    expect(computeFire(flat, FIRE_DEFAULTS).osc[39]).toBeCloseTo(0, 12)
  })
})

describe('DeadLine', () => {
  const c = wave(300)
  const r = computeDeadLine(c, DEADLINE_DEFAULTS)
  it('alternates Buy / Sell and carries the signal close forward', () => {
    const sigs = r.buy.map((b, i) => (b ? 1 : r.sell[i] ? -1 : 0)).filter((v) => v !== 0)
    expect(sigs.length).toBeGreaterThan(4)
    for (let k = 1; k < sigs.length; k++) expect(sigs[k]).toBe(-sigs[k - 1])
    const i = r.buy.indexOf(true)
    expect(r.entry[i]).toBe(c[i].close)
    expect(r.entry[i + 1]).toBe(c[i].close)
    expect(r.dir[i + 1]).toBe(1)
  })
})

describe('bar replay: no look-ahead', () => {
  const c = wave(260)
  it('every bar of a clipped series matches the full-history result', () => {
    const fa = computeAliveDead(c, ALIVE_DEAD_DEFAULTS)
    const ff = computeFire(c, FIRE_DEFAULTS)
    const fd = computeDeadLine(c, DEADLINE_DEFAULTS)
    for (const k of [40, 77, 150, 211]) {
      const a = computeAliveDead(c.slice(0, k), ALIVE_DEAD_DEFAULTS)
      const f = computeFire(c.slice(0, k), FIRE_DEFAULTS)
      const d = computeDeadLine(c.slice(0, k), DEADLINE_DEFAULTS)
      expect(a.alive).toEqual(fa.alive.slice(0, k))
      expect(a.dead).toEqual(fa.dead.slice(0, k))
      expect(a.color).toEqual(fa.color.slice(0, k))
      expect(a.tp1).toEqual(fa.tp1.slice(0, k))
      expect(f.osc).toEqual(ff.osc.slice(0, k))
      expect(d.buy).toEqual(fd.buy.slice(0, k))
      expect(d.entry).toEqual(fd.entry.slice(0, k))
    }
  })

  it('a replayed last bar counts as closed; a live one does not', () => {
    const now = 10_000_000
    const past = wave(10, now - 20 * 60_000)
    expect(lastBarOpen(past, now)).toBe(false)
    const live = wave(10, now - 9 * 60_000 - 30_000)
    expect(lastBarOpen(live, now)).toBe(true)
  })
})

describe('other timeframe', () => {
  const M15 = 900_000
  const H1 = 3_600_000
  const now = 10_000 * H1
  // 400 closed 15m candles, starting on an hour boundary
  const c = wave(400, now - 400 * M15 - H1, M15)

  it('combines four 15m candles into one 1h candle', () => {
    const m = mapToTimeframe(c, 60, true, now)!
    expect(m.htf).toHaveLength(100)
    expect(m.htf[3]).toMatchObject({ time: c[12].time, open: c[12].open, close: c[15].close })
    expect(m.htf[3].high).toBe(Math.max(...c.slice(12, 16).map((x) => x.high)))
    expect(m.htf[3].low).toBe(Math.min(...c.slice(12, 16).map((x) => x.low)))
  })

  it('Chart, a lower timeframe or a non-multiple uses the chart itself', () => {
    expect(mapToTimeframe(c, 0, true, now)).toBeNull()
    expect(mapToTimeframe(c, 5, true, now)).toBeNull()
    expect(mapToTimeframe(c, 15, true, now)).toBeNull()
    expect(mapToTimeframe(c, 20, true, now)).toBeNull()
  })

  it('waiting for closes: a 1h value shows on the 15m bar that closes the hour and holds until the next close', () => {
    const m = mapToTimeframe(c, 60, true, now)!
    expect(m.value.slice(0, 8)).toEqual([-1, -1, -1, 0, 0, 0, 0, 1])
    expect(m.event[0]).toBe(3)
  })

  it('1h signals land on the 15m bar that closes the signal hour', () => {
    const htf = mapToTimeframe(c, 60, true, now)!.htf
    const direct = computeDeadLine(htf, DEADLINE_DEFAULTS)
    const onChart = deadLineOnChart(c, DEADLINE_DEFAULTS, 60, true, now)
    const want = direct.buy.flatMap((b, k) => (b ? [k * 4 + 3] : []))
    const got = onChart.buy.flatMap((b, i) => (b ? [i] : []))
    expect(want.length).toBeGreaterThan(2)
    expect(got).toEqual(want)
  })

  it('waiting for closes, replay at any 15m bar matches the full chart up to that bar', () => {
    const fa = aliveDeadOnChart(c, ALIVE_DEAD_DEFAULTS, 60, true, now)
    const ff = fireOnChart(c, FIRE_DEFAULTS, 240, true, now)
    const fd = deadLineOnChart(c, DEADLINE_DEFAULTS, 60, true, now)
    for (const k of [150, 201, 302, 333]) {
      const a = aliveDeadOnChart(c.slice(0, k), ALIVE_DEAD_DEFAULTS, 60, true, now)
      const f = fireOnChart(c.slice(0, k), FIRE_DEFAULTS, 240, true, now)
      const d = deadLineOnChart(c.slice(0, k), DEADLINE_DEFAULTS, 60, true, now)
      expect(a.alive).toEqual(fa.alive.slice(0, k))
      expect(a.color).toEqual(fa.color.slice(0, k))
      expect(a.tp1).toEqual(fa.tp1.slice(0, k))
      expect(f.osc).toEqual(ff.osc.slice(0, k))
      expect(f.cross).toEqual(ff.cross.slice(0, k))
      expect(d.buy).toEqual(fd.buy.slice(0, k))
      expect(d.entry).toEqual(fd.entry.slice(0, k))
    }
  })

  it('not waiting: the forming hour shows, but its signal waits for the hour to close', () => {
    const m = mapToTimeframe(c.slice(0, 202), 60, false, now)!
    expect(m.lastOpen).toBe(true)
    expect(m.value[201]).toBe(50)
    const r = computeAliveDead(m.htf, { ...ALIVE_DEAD_DEFAULTS, wait: true }, true)
    expect(r.alive[50] || r.dead[50]).toBe(false)
  })
})
