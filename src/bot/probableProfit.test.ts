import { describe, expect, it } from 'vitest'
import { indibotAlerts } from './detect'
import { isProbableProfit, PROBABLE_PROFIT_TAG } from './probableProfit'
import type { Candle } from '../core/types'

// IST = UTC + 5:30
const ist = (iso: string) => Date.parse(`${iso}+05:30`)

describe('isProbableProfit', () => {
  it('tags ETH and BTC in the five IST slots', () => {
    expect(isProbableProfit('ETHUSD', ist('2026-12-23T18:00:00'))).toBe(true) // Wed 18:00
    expect(isProbableProfit('BTCUSD', ist('2026-12-25T20:59:00'))).toBe(true) // Fri 20:59
    expect(isProbableProfit('ETHUSD', ist('2026-12-25T03:30:00'))).toBe(true) // Fri 03:30
    expect(isProbableProfit('BTCUSD', ist('2026-12-21T12:05:00'))).toBe(true) // Mon 12:05
    expect(isProbableProfit('ETHUSD', ist('2026-12-27T08:55:00'))).toBe(true) // Sun 08:55
  })
  it('does not tag outside the slots or for gold', () => {
    expect(isProbableProfit('ETHUSD', ist('2026-12-25T21:00:00'))).toBe(false) // Fri 21:00, slot ends
    expect(isProbableProfit('ETHUSD', ist('2026-12-24T19:00:00'))).toBe(false) // Thu 19:00
    expect(isProbableProfit('BTCUSD', ist('2026-12-21T09:30:00'))).toBe(false) // Mon 09:30
    expect(isProbableProfit('XAUTUSD', ist('2026-12-23T19:00:00'))).toBe(false) // gold, Wed 19:00
  })
})

describe('indibotAlerts tag', () => {
  // a 5m series that falls then rises, so the EMAs cross; then check whichever signals appear
  const start = ist('2026-12-23T00:00:00')
  const candles: Candle[] = Array.from({ length: 600 }, (_, i) => {
    const c = 1500 + 30 * Math.sin(i / 25)
    return { time: start + i * 300_000, open: c, high: c + 2, low: c - 2, close: c, volume: 1 }
  })
  it('puts the tag first only on signals that close inside a slot', () => {
    const alerts = indibotAlerts('ETHUSD', '5m', candles, 0)
    expect(alerts.length).toBeGreaterThan(2)
    for (const a of alerts) {
      const closedAt = a.time + 300_000
      const tagged = a.caption.startsWith(`<b>${PROBABLE_PROFIT_TAG}</b>\n`) && a.simple.startsWith(`<b>${PROBABLE_PROFIT_TAG}</b>\n`)
      expect(tagged).toBe(isProbableProfit('ETHUSD', closedAt))
    }
    expect(alerts.some((a) => isProbableProfit('ETHUSD', a.time + 300_000))).toBe(true)
  })
})
