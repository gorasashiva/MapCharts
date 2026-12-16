import { describe, expect, it } from 'vitest'
import { computeBulbMtf, resampleBulbBars, type BulbMtfBar } from './bulbMtfModel'

const H = 3_600_000
const M5 = 300_000

/** Seeded random-walk 5m gold-like series with swings, starting on a Monday 00:00 UTC. */
function series(days: number, seed = 7): BulbMtfBar[] {
  let s = seed
  const rnd = (): number => {
    s = (s * 1664525 + 1013904223) % 4294967296
    return s / 4294967296
  }
  const start = Date.UTC(2026, 5, 1) // Mon 2026-06-01
  const out: BulbMtfBar[] = []
  let p = 4000
  for (let i = 0; i < days * 288; i++) {
    const drift = Math.sin(i / 400) * 0.6 // slow swings so RSI reaches the extremes
    const o = p
    p = p + drift + (rnd() - 0.5) * 4
    out.push({ time: start + i * M5, open: o, high: Math.max(o, p) + rnd() * 1.5, low: Math.min(o, p) - rnd() * 1.5, close: p })
  }
  return out
}

const key = (r: ReturnType<typeof computeBulbMtf>): string => JSON.stringify({ s: r.setups.map((x) => [x.time, x.dir, x.status]), t: r.trades.map((x) => [x.entryTime, x.side, x.entry, x.stop, x.exitTime, x.exitPrice]) })

describe('computeBulbMtf', () => {
  const bars = series(90)
  const full = computeBulbMtf(bars, {}, false)

  it('finds aligned setups and arrow-confirmed trades on a swinging series', () => {
    expect(full.setups.length).toBeGreaterThan(3)
    expect(full.trades.length).toBeGreaterThan(0)
    for (const t of full.trades) {
      // stop sits beyond the entry on the losing side
      expect(t.side > 0 ? t.stop <= t.entry : t.stop >= t.entry).toBe(true)
      expect(t.entryTime).toBeGreaterThan(t.setupTime)
      expect(t.entryTime - t.setupTime).toBeLessThanOrEqual(3 * H)
    }
  })

  it('never uses the future: adding later bars leaves earlier setups and closed trades unchanged', () => {
    const cut = bars.length - 288 * 20
    const part = computeBulbMtf(bars.slice(0, cut), {}, false)
    const lastT = bars[cut - 1].time
    const doneBefore = (r: typeof full): string =>
      key({ ...r, setups: r.setups.filter((x) => x.time <= lastT - 4 * H), trades: r.trades.filter((x) => x.exitTime !== null && x.exitTime <= lastT) })
    expect(doneBefore(part)).toBe(doneBefore(full))
  })

  it('gives the same result from 5m, 15m and 1h chart candles', () => {
    const r15 = computeBulbMtf(resampleBulbBars(bars, 15, false), {}, false)
    const r60 = computeBulbMtf(resampleBulbBars(bars, 60, false), {}, false)
    expect(key(r15)).toBe(key(full))
    expect(key(r60)).toBe(key(full))
  })

  it('drops the forming hour on a live chart', () => {
    const live = computeBulbMtf(bars, {}, true)
    expect(live.hours.length).toBe(full.hours.length - 1)
  })

  it('ignores weekend bars (Fri 17:00 – Sun 18:00 New York)', () => {
    for (const h of full.hours) expect(new Date(h.time).getUTCDay()).not.toBe(6) // no Saturday hours
    const keepAll = computeBulbMtf(bars, { excludeWeekend: false }, false)
    expect(keepAll.hours.length).toBeGreaterThan(full.hours.length)
  })

  it('reports the top-down state highest timeframe first', () => {
    expect(full.state.map((s) => s.label)).toEqual(['4H', '2H', '1H'])
  })
})
