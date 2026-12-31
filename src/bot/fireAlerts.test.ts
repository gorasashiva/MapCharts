import { describe, expect, it } from 'vitest'
import type { Candle } from '../core/types'
import { computeFire, FIRE_DEFAULTS } from '../overlays/jkFireDeadlineModel'
import { parseConfig } from './config'
import { fireColorAlerts } from './fireAlerts'

const M5 = 300_000
const M15 = 900_000
const START = Date.UTC(2026, 11, 1, 0, 0)
function wave(n: number): Candle[] {
  const out: Candle[] = []
  for (let i = 0; i < n; i++) {
    const c = 4000 + 20 * Math.sin(i / 9) + 7 * Math.sin(i / 2.3)
    const o = i ? out[i - 1].close : c
    out.push({ time: START + i * M5, open: o, high: Math.max(o, c) + 1, low: Math.min(o, c) - 1, close: c, volume: 1 })
  }
  return out
}
const now = (c: Candle[]) => c[c.length - 1].time + M5 + 5000

describe('fireColorAlerts', () => {
  it('fires on every 15m colour change, on the 5m bar that closes the 15m candle', () => {
    const c = wave(600)
    const alerts = fireColorAlerts('XAUTUSD', '5m', '15m', c, 0, now(c))
    // reference: Fire on 15m candles built by hand
    const h: Candle[] = []
    for (let i = 0; i < c.length; i += 3) {
      const s = c.slice(i, i + 3)
      h.push({ time: s[0].time, open: s[0].open, high: Math.max(...s.map((x) => x.high)), low: Math.min(...s.map((x) => x.low)), close: s[2].close, volume: 3 })
    }
    const f = computeFire(h, FIRE_DEFAULTS)
    const changes: { t: number; side: number }[] = []
    for (let k = 1; k < h.length; k++) if (f.osc[k] !== null && f.osc[k - 1] !== null && f.rising[k] !== f.rising[k - 1]) changes.push({ t: h[k].time + 2 * M5, side: f.rising[k] ? 1 : -1 })
    expect(changes.length).toBeGreaterThan(10)
    expect(alerts.map((a) => ({ t: a.time, side: a.side }))).toEqual(changes)
    for (const a of alerts) expect((a.time + M5) % M15).toBe(0)
    // colours alternate, both above and below zero are reported
    for (let i = 1; i < alerts.length; i++) expect(alerts[i].side).toBe(-alerts[i - 1].side)
    expect(alerts.some((a) => a.caption.includes('above zero'))).toBe(true)
    expect(alerts.some((a) => a.caption.includes('below zero'))).toBe(true)
  })

  it('only reports bars after sinceOpen, with stable keys', () => {
    const c = wave(600)
    const all = fireColorAlerts('XAUTUSD', '5m', '15m', c, 0, now(c))
    const cut = all[Math.floor(all.length / 2)].time
    const later = fireColorAlerts('XAUTUSD', '5m', '15m', c, cut, now(c))
    expect(later).toEqual(all.filter((a) => a.time > cut))
    expect(new Set(all.map((a) => a.key)).size).toBe(all.length)
    expect(all[0].key).toMatch(/^fire\|XAUTUSD\|5m\|15m\|\d+$/)
  })

  it('does not repaint: a shorter history gives the same alerts up to its end', () => {
    const c = wave(600)
    const all = fireColorAlerts('XAUTUSD', '5m', '15m', c, 0, now(c))
    for (const n of [400, 451, 502]) {
      const part = c.slice(0, n)
      expect(fireColorAlerts('XAUTUSD', '5m', '15m', part, 0, now(part))).toEqual(all.filter((a) => a.time <= part[n - 1].time))
    }
  })
})

describe('fire config', () => {
  it('defaults to gold, 15m Fire on a 5m chart', () => {
    expect(parseConfig({}).fire).toBeNull()
    expect(parseConfig({ fire: {} }).fire).toEqual({ symbols: ['XAUTUSD'], tf: '5m', calcTf: '15m' })
    expect(parseConfig({ fire: { symbols: ['BTCUSD', 'ETHUSD'], tf: '5m', calcTf: '1h' } }).fire).toEqual({ symbols: ['BTCUSD', 'ETHUSD'], tf: '5m', calcTf: '1h' })
  })
  it('rejects bad settings', () => {
    expect(() => parseConfig({ fire: { calcTf: '3m' } })).toThrow(/calcTf/)
    expect(() => parseConfig({ fire: { symbols: ['SOLUSD'] } })).toThrow(/SOLUSD/)
  })
})
