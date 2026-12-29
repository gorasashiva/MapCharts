import { describe, expect, it } from 'vitest'
import { BigTradeTape, bigTradeAlerts, readyClose, SETTLE_MS } from './bigTradeAlerts'
import { parseConfig } from './config'

const T0 = Date.parse('2026-12-29T10:00:00Z')
const us = (ms: number) => ms * 1000
/** One taker order of `n` prints 5 ms apart, sweeping the book in its own direction. */
function order(tape: BigTradeTape, atMs: number, side: 'buy' | 'sell', qtyEach: number, n: number, price: number) {
  for (let i = 0; i < n; i++) tape.push({ tUs: us(atMs + i * 5), price: price + (side === 'buy' ? i : -i) * 0.01, qty: qtyEach, side })
}

describe('BigTradeTape', () => {
  it('keeps cumulative clusters of at least minVolume only', () => {
    const tape = new BigTradeTape(100)
    order(tape, T0 + 20_000, 'buy', 30, 4, 3600) // 120 oz in one taker order
    order(tape, T0 + 40_000, 'sell', 5, 1, 3601) // small
    order(tape, T0 + 90_000, 'sell', 50, 3, 3599) // 150 oz
    tape.flush(T0 + 95_000)
    expect(tape.clusters.map((c) => [c.side, Math.round(c.qty)])).toEqual([['buy', 120], ['sell', 150]])
    expect(tape.openSince).toBeNull()
  })

  it('merges orders at the same price inside the cluster window (cumulative mode)', () => {
    const tape = new BigTradeTape(100)
    order(tape, T0 + 1000, 'buy', 30, 2, 3600) // 60
    order(tape, T0 + 1100, 'buy', 25, 2, 3600) // +50, 100 ms later at the same price
    tape.flush(T0 + 5000)
    expect(tape.clusters.length).toBe(1)
    expect(tape.clusters[0].qty).toBeCloseTo(110)
  })

  it('reports the start of a cluster that is still open', () => {
    const tape = new BigTradeTape(100)
    order(tape, T0 + 59_900, 'buy', 40, 3, 3600)
    expect(tape.openSince).toBe(T0 + 59_900)
    tape.flush(T0 + 59_900 + 300) // not quiet long enough yet
    expect(tape.openSince).toBe(T0 + 59_900)
    tape.flush(T0 + 62_000)
    expect(tape.openSince).toBeNull()
    expect(tape.clusters.length).toBe(1)
  })
})

describe('readyClose', () => {
  it('waits a few seconds after the close', () => {
    expect(readyClose('1m', T0 + 60_000 + SETTLE_MS - 1, null)).toBe(T0)
    expect(readyClose('1m', T0 + 60_000 + SETTLE_MS, null)).toBe(T0 + 60_000)
    expect(readyClose('3m', T0 + 4 * 60_000, null)).toBe(T0 + 3 * 60_000)
  })
  it('holds back the candle an open cluster started in', () => {
    expect(readyClose('1m', T0 + 65_000, T0 + 59_000)).toBe(T0)
    expect(readyClose('1m', T0 + 65_000, T0 + 61_000)).toBe(T0 + 60_000)
  })
})

describe('bigTradeAlerts', () => {
  const tape = new BigTradeTape(100)
  order(tape, T0 + 20_000, 'buy', 30, 4, 3600)
  order(tape, T0 + 90_000, 'sell', 50, 3, 3599)
  tape.flush(T0 + 200_000)

  it('one message per candle with big trades, by the candle the trade started in', () => {
    const a = bigTradeAlerts('XAUTUSD', '1m', tape.clusters, 100, T0 - 60_000, T0 + 3 * 60_000)
    expect(a.map((x) => x.key)).toEqual([`bigtrades|XAUTUSD|1m|${T0}`, `bigtrades|XAUTUSD|1m|${T0 + 60_000}`])
    expect(a[0].side).toBe(1)
    expect(a[0].textOnly).toBe(true)
    expect(a[0].caption).toContain('🟢 BUY <b>120 oz</b> @ <code>3,600.02</code>')
    expect(a[0].caption).toContain('1m candle closed 29 Dec 15:31 IST')
    expect(a[1].caption).toContain('🔴 SELL <b>150 oz</b>')
  })

  it('a 3m candle holds both, and is only reported once it has closed', () => {
    expect(bigTradeAlerts('XAUTUSD', '3m', tape.clusters, 100, T0 - 180_000, T0 + 120_000)).toEqual([])
    const a = bigTradeAlerts('XAUTUSD', '3m', tape.clusters, 100, T0 - 180_000, T0 + 180_000)
    expect(a.length).toBe(1)
    expect(a[0].caption).toContain('Buyers 120 oz · Sellers 150 oz · min 100 oz, cumulative')
    expect(a[0].side).toBe(-1)
  })

  it('skips candles already reported', () => {
    expect(bigTradeAlerts('XAUTUSD', '1m', tape.clusters, 100, T0, T0 + 3 * 60_000).map((x) => x.time)).toEqual([T0 + 60_000])
  })
})

describe('bigTrades config', () => {
  it('is off by default and defaults to gold 1m/3m/5m, 100', () => {
    expect(parseConfig({}).bigTrades).toBeNull()
    expect(parseConfig({ bigTrades: {} }).bigTrades).toEqual({ symbols: ['XAUTUSD'], tfs: ['1m', '3m', '5m'], minVolume: 100 })
    expect(parseConfig({ bigTrades: { tfs: ['5m', '1m'], minVolume: 150 } }).bigTrades?.tfs).toEqual(['1m', '5m'])
  })
  it('rejects bad values', () => {
    expect(() => parseConfig({ bigTrades: { tfs: ['2m'] } })).toThrow(/timeframe/)
    expect(() => parseConfig({ bigTrades: { minVolume: 0 } })).toThrow(/minVolume/)
    expect(() => parseConfig({ bigTrades: { symbols: ['XAUUSDT'] } })).toThrow(/XAUUSDT/)
  })
})
