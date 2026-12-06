import { describe, expect, it } from 'vitest'
import type { Candle } from '../core/types'
import { computePeriodKeys, weekdayOf } from './periodKeys'
import { VEA_DEFAULTS, computeVwapEmaAngle } from './vwapEmaAngleModel'
import { DC_CPR_BB_DEFAULTS, computeDcCprBb, cprFrom } from './dcCprBbModel'
import { EAGLE_DEFAULTS, computeEagleScalping } from './eagleScalpingModel'
import { SUPER_INDIBOT_DEFAULTS, computeSuperIndibot } from './superIndibotModel'

const H = 3_600_000
const DAY = 24 * H

/** Deterministic pseudo-random walk of 15m candles starting on a Monday 00:00 UTC. */
function walk(n: number, start = Date.UTC(2026, 0, 5), step = 15 * 60_000): Candle[] {
  let seed = 7
  const rnd = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  const out: Candle[] = []
  let p = 100
  for (let i = 0; i < n; i++) {
    const o = p
    const c = o + (rnd() - 0.5) * 2
    const h = Math.max(o, c) + rnd()
    const l = Math.min(o, c) - rnd()
    out.push({ time: start + i * step, open: o, high: h, low: l, close: c, volume: 1 + rnd() * 10 })
    p = c
  }
  return out
}

describe('periodKeys', () => {
  it('weekday and Monday-start weeks', () => {
    const mon = Date.UTC(2026, 0, 5) / DAY
    expect(weekdayOf(mon)).toBe(0)
    expect(weekdayOf(mon + 6)).toBe(6)
    const k = computePeriodKeys([Date.UTC(2026, 0, 4, 12), Date.UTC(2026, 0, 5, 1), Date.UTC(2026, 0, 11, 23)], 'BTCUSD')
    expect(k.week[0]).not.toBe(k.week[1]) // Sunday → Monday is a new week
    expect(k.week[1]).toBe(k.week[2]) // Monday … Sunday
  })

  it('gold day opens at 18:00 New York and follows daylight saving', () => {
    // summer (EDT): 22:00 UTC; winter (EST): 23:00 UTC
    const s = computePeriodKeys([Date.UTC(2026, 6, 6, 21, 59), Date.UTC(2026, 6, 6, 22, 0)], 'XAUTUSD')
    expect(s.day[1]).toBe(s.day[0] + 1)
    const w = computePeriodKeys([Date.UTC(2026, 0, 6, 22, 30), Date.UTC(2026, 0, 6, 23, 0)], 'XAUTUSD')
    expect(w.day[1]).toBe(w.day[0] + 1)
    // the session opening Sunday evening is Monday's
    const sun = computePeriodKeys([Date.UTC(2026, 0, 4, 23, 30)], 'XAUTUSD')
    expect(weekdayOf(sun.day[0])).toBe(0)
  })
})

describe('VWAP Angle model', () => {
  const candles = walk(400)

  it('EMA is Pine ta.ema (SMA seed) and VWAP resets each session', () => {
    const r = computeVwapEmaAngle(candles, 'BTCUSD', VEA_DEFAULTS)
    const len = VEA_DEFAULTS.emaLength
    expect(Number.isNaN(r.ema[len - 2])).toBe(true)
    let e = candles.slice(0, len).reduce((s, c) => s + c.close, 0) / len
    expect(r.ema[len - 1]).toBeCloseTo(e, 10)
    for (let i = len; i < candles.length; i++) e = (2 / (len + 1)) * candles[i].close + (1 - 2 / (len + 1)) * e
    expect(r.ema[candles.length - 1]).toBeCloseTo(e, 8)

    // brute-force VWAP of the last session
    const last = candles.length - 1
    let s = last
    while (s > 0 && !r.newPeriod[s]) s--
    let pv = 0
    let v = 0
    for (let i = s; i <= last; i++) {
      const c = candles[i]
      pv += ((c.high + c.low + c.close) / 3) * c.volume
      v += c.volume
    }
    expect(r.vwap[last]).toBeCloseTo(pv / v, 8)
    expect(r.newPeriod.reduce((a, b) => a + b, 0)).toBe(Math.ceil((400 * 15) / 1440))
  })

  it('signal follows the angle threshold; confluence matches the script', () => {
    const r = computeVwapEmaAngle(candles, 'BTCUSD', { ...VEA_DEFAULTS, angleThreshold: 5 })
    for (let i = 30; i < candles.length; i++) {
      const a = r.angle[i]
      expect(r.signal[i]).toBe(a > 5 ? 1 : a < -5 ? -1 : 0)
      const c = candles[i].close
      if (r.signal[i] === 1 && c > r.vwap[i]) expect([1, 2]).toContain(r.setup[i])
      if (r.signal[i] === -1 && c < r.vwap[i]) expect([5, 6]).toContain(r.setup[i])
    }
  })
})

describe('DC CPR BB model', () => {
  const candles = walk(96 * 20) // 20 days of 15m

  it('rolling windows match brute force (Donchian, BB stdev, WMA, SMA)', () => {
    for (const bbMa of ['sma', 'wma', 'ema', 'vwma'] as const) {
      const o = { ...DC_CPR_BB_DEFAULTS, bbMa }
      const r = computeDcCprBb(candles, 'BTCUSD', o)
      for (const i of [19, 20, 500, candles.length - 1]) {
        const win = candles.slice(i - 19, i + 1)
        expect(r.dcUp[i]).toBe(Math.max(...win.map((c) => c.high)))
        expect(r.dcLo[i]).toBe(Math.min(...win.map((c) => c.low)))
        const xs = win.map((c) => c.close)
        const mean = xs.reduce((a, b) => a + b, 0) / 20
        const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / 20)
        expect(r.bbUp[i] - r.bbBasis[i]).toBeCloseTo(2 * sd, 6)
        if (bbMa === 'sma') expect(r.bbBasis[i]).toBeCloseTo(mean, 8)
        if (bbMa === 'wma') expect(r.bbBasis[i]).toBeCloseTo(xs.reduce((a, b, k) => a + b * (k + 1), 0) / 210, 8)
      }
    }
  })

  it('daily CPR uses the previous complete day; the first, partial day is skipped', () => {
    const cs = candles.slice(10) // day 1 starts mid-day
    const r = computeDcCprBb(cs, 'BTCUSD', DC_CPR_BB_DEFAULTS)
    const first = r.cprD[0]
    // day 1 partial → day 2 gets no CPR; day 2 complete → day 3's CPR
    expect(cs[first.from].time).toBe(Date.UTC(2026, 0, 7))
    const day2 = cs.filter((c) => c.time >= Date.UTC(2026, 0, 6) && c.time < Date.UTC(2026, 0, 7))
    const want = cprFrom(Math.max(...day2.map((c) => c.high)), Math.min(...day2.map((c) => c.low)), day2[day2.length - 1].close)
    expect(first.lv.p).toBeCloseTo(want.p, 10)
    expect(first.lv.tc).toBeGreaterThanOrEqual(first.lv.bc)
    expect(r.cprD.length).toBe(18)
    expect(r.cprW.length).toBe(1) // weeks: partial wk1, full wk2 → CPR on wk3
  })

  it('BUY / SELL only on a candle that crosses every line in its body', () => {
    const r = computeDcCprBb(candles, 'BTCUSD', DC_CPR_BB_DEFAULTS)
    for (let i = 0; i < candles.length; i++) {
      if (!r.signal[i]) continue
      const c = candles[i]
      const ls = [r.dcMid[i], r.bbBasis[i], r.sma1[i], r.sma2[i]]
      if (r.signal[i] === 1) {
        expect(c.open).toBeLessThan(Math.min(...ls))
        expect(c.close).toBeGreaterThan(Math.max(...ls))
        expect(c.close).toBeGreaterThan(r.dayOpen[i])
      } else {
        expect(c.open).toBeGreaterThan(Math.max(...ls))
        expect(c.close).toBeLessThan(Math.min(...ls))
      }
    }
  })

  it('computes 20k bars fast', () => {
    const big = walk(20_000, Date.UTC(2026, 0, 5), 60_000)
    const run = (): void => {
      computeDcCprBb(big, 'XAUTUSD', DC_CPR_BB_DEFAULTS)
      computeVwapEmaAngle(big, 'XAUTUSD', { ...VEA_DEFAULTS, angleBasis: 'atr' })
    }
    run() // warm-up (JIT)
    let best = Infinity
    for (let k = 0; k < 3; k++) {
      const t0 = performance.now()
      run()
      best = Math.min(best, performance.now() - t0)
    }
    expect(best).toBeLessThan(80) // ~15 ms on a laptop; generous for parallel test runs
  })
})

/** Independent Wilder ATR: SMA seed over the first `len` true ranges, then RMA. */
function atrRef(cs: Candle[], len: number): number[] {
  const tr = cs.map((c, i) => (i === 0 ? c.high - c.low : Math.max(c.high - c.low, Math.abs(c.high - cs[i - 1].close), Math.abs(c.low - cs[i - 1].close))))
  const out = new Array<number>(cs.length).fill(Number.NaN)
  let prev = tr.slice(0, len).reduce((a, b) => a + b, 0) / len
  out[len - 1] = prev
  for (let i = len; i < cs.length; i++) {
    prev = (prev * (len - 1) + tr[i]) / len
    out[i] = prev
  }
  return out
}

describe('Eagle Scalping model (indicators collate / indicator 4)', () => {
  const candles = walk(2000)
  const side = Math.floor(24 / 2) // Aggressive window 24

  it('reports exactly the confirmed pivots (Pine ta.pivothigh / ta.pivotlow)', () => {
    const r = computeEagleScalping(candles, { ...EAGLE_DEFAULTS, mode: 'Aggressive' })
    expect(r.pivotSide).toBe(side)
    const want: number[] = []
    for (let i = side; i + side < candles.length; i++) {
      let low = true
      let high = true
      for (let k = 1; k <= side; k++) {
        if (candles[i - k].low <= candles[i].low || candles[i + k].low < candles[i].low) low = false
        if (candles[i - k].high >= candles[i].high || candles[i + k].high > candles[i].high) high = false
      }
      if (low || high) want.push(i)
    }
    expect(r.signals.map((s) => s.index)).toEqual(want)
    expect(want.length).toBeGreaterThan(5)
    for (const s of r.signals) expect(s.confirmedAt).toBe(s.index + side)
  })

  it('entry, ATR stop and five R-multiple targets follow the script', () => {
    const o = { ...EAGLE_DEFAULTS, mode: 'Aggressive' as const, atrLength: 14, riskMultiplier: 3 }
    const r = computeEagleScalping(candles, o)
    const atr = atrRef(candles, 14)
    for (const s of r.signals) {
      const c = candles[s.index]
      const base = Number.isFinite(atr[s.index]) && atr[s.index] !== 0 ? atr[s.index] * 3 : c.high - c.low
      expect(s.entry).toBe(c.close)
      const buy = s.dir === 1
      expect(s.stop).toBeCloseTo(buy ? c.low - base : c.high + base, 8)
      const risk = Math.abs(s.entry - s.stop)
      expect(s.targets).toHaveLength(5)
      s.targets.forEach((t, k) => expect(t).toBeCloseTo(s.entry + s.dir * risk * (k + 1), 8))
    }
  })

  it('each signal\'s levels end where the next pivot starts; the last runs to the chart end', () => {
    const r = computeEagleScalping(candles)
    for (let i = 0; i < r.signals.length - 1; i++) expect(r.signals[i].endIndex).toBe(r.signals[i + 1].index)
    expect(r.signals[r.signals.length - 1].endIndex).toBe(candles.length - 1)
  })

  it("'confirmation' entry starts the trade on the bar that confirmed the pivot, at that bar's close", () => {
    const o = { ...EAGLE_DEFAULTS, mode: 'Aggressive' as const, atrLength: 14, riskMultiplier: 3 }
    const orig = computeEagleScalping(candles, { ...o, entry: 'pivot' })
    const conf = computeEagleScalping(candles, { ...o, entry: 'confirmation' })
    const atr = atrRef(candles, 14)
    expect(conf.signals.map((s) => s.index)).toEqual(orig.signals.map((s) => s.index)) // same pivots, only the entry moves
    for (const s of conf.signals) {
      expect(s.entryIndex).toBe(s.confirmedAt)
      expect(s.entry).toBe(candles[s.confirmedAt].close)
      // the stop is still beyond the pivot's own extreme, by the same ATR distance as the original
      const c = candles[s.index]
      const base = Number.isFinite(atr[s.index]) && atr[s.index] !== 0 ? atr[s.index] * 3 : c.high - c.low
      expect(s.stop).toBeCloseTo(s.dir > 0 ? c.low - base : c.high + base, 8)
      const risk = Math.abs(s.entry - s.stop)
      s.targets.forEach((t, k) => expect(t).toBeCloseTo(s.entry + s.dir * risk * (k + 1), 8))
      expect(s.dir > 0 ? s.stop < s.entry : s.stop > s.entry).toBe(true)
    }
    for (let i = 0; i < conf.signals.length - 1; i++) expect(conf.signals[i].endIndex).toBe(conf.signals[i + 1].entryIndex)
    // the original mode is unchanged: it starts on the pivot itself
    for (const s of orig.signals) expect(s.entryIndex).toBe(s.index)
  })

  it('slower modes use a wider pivot window and fewer signals', () => {
    const fast = computeEagleScalping(candles, { ...EAGLE_DEFAULTS, mode: 'Aggressive' })
    const slow = computeEagleScalping(candles, { ...EAGLE_DEFAULTS, mode: 'Day' })
    expect(slow.pivotSide).toBe(50)
    expect(slow.signals.length).toBeLessThan(fast.signals.length)
  })
})

describe('SUPER INDIBOT model (indicators collate / indicator 5)', () => {
  const candles = walk(3000)

  it('signals are EMA(11) / EMA(34) crossovers on Pine ta.ema (seeded with the first close)', () => {
    const r = computeSuperIndibot(candles, SUPER_INDIBOT_DEFAULTS)
    const ema = (len: number): number[] => {
      const a = 2 / (len + 1)
      const out: number[] = []
      let p = candles[0].close
      for (let i = 0; i < candles.length; i++) {
        p = i === 0 ? candles[0].close : candles[i].close * a + p * (1 - a)
        out.push(p)
      }
      return out
    }
    const fast = ema(11)
    const slow = ema(34)
    const want: number[] = []
    for (let i = 1; i < candles.length; i++) {
      if ((fast[i] > slow[i] && fast[i - 1] <= slow[i - 1]) || (slow[i] > fast[i] && slow[i - 1] <= fast[i - 1])) want.push(i)
    }
    expect(r.trades.map((t) => t.index)).toEqual(want)
    expect(want.length).toBeGreaterThan(5)
    r.trades.forEach((t) => expect(t.dir).toBe(fast[t.index] > slow[t.index] ? 1 : -1))
    expect(r.bullish[candles.length - 1]).toBe(slow[candles.length - 1] < fast[candles.length - 1])
  })

  it('entry, ATR stop and take-profit levels follow the script', () => {
    const r = computeSuperIndibot(candles, SUPER_INDIBOT_DEFAULTS)
    const atr = atrRef(candles, 14)
    for (const t of r.trades) {
      expect(t.entry).toBe(candles[t.index].close)
      const risk = atr[t.index] * 2
      if (!Number.isFinite(risk)) continue
      expect(t.stop).toBeCloseTo(t.entry - t.dir * risk, 8)
      expect(t.targets).toHaveLength(4)
      t.targets.forEach((tp, k) => expect(tp).toBeCloseTo(t.entry + t.dir * risk * (k + 1), 8))
    }
  })

  it('take-profit count setting trims the targets (1-4)', () => {
    for (const n of [1, 2, 3, 4]) {
      const r = computeSuperIndibot(candles, { ...SUPER_INDIBOT_DEFAULTS, takeProfitCount: n })
      expect(r.trades.every((t) => t.targets.length === n)).toBe(true)
    }
  })

  it('hit counters are consistent: TP1 >= TP2 >= TP3 >= TP4, samples within the trades', () => {
    const r = computeSuperIndibot(candles, SUPER_INDIBOT_DEFAULTS)
    expect(r.tpHits[0]).toBeGreaterThanOrEqual(r.tpHits[1])
    expect(r.tpHits[1]).toBeGreaterThanOrEqual(r.tpHits[2])
    expect(r.tpHits[2]).toBeGreaterThanOrEqual(r.tpHits[3])
    expect(r.stopHits).toBeLessThanOrEqual(r.trades.length)
    expect(r.accuracySamples).toBeLessThanOrEqual(r.trades.length)
    expect(r.successfulSignals).toBeLessThanOrEqual(r.accuracySamples)
  })
})
