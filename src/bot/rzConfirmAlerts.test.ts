import { describe, expect, it } from 'vitest'
import { rzConfirmAlerts, rzConfirmLiveStops } from './rzConfirmAlerts.ts'
import type { RzConfirmTrade } from '../overlays/rzConfirmModel.ts'

const base: RzConfirmTrade = { side: 1, tf: '5m', entryT: 1_000, entry: 100, stop: 95, partialT: 2_000, partialPx: 104, exitT: 3_000, exitPx: 110, exitReason: 'reverse', pts: null, arrowT: 900, rzPrice: 95, cprLevel: 96 }

describe('rzConfirmAlerts', () => {
  it('posts entry, 50% exit and final exit, each after the previous one', () => {
    const a = rzConfirmAlerts('BTCUSD', '5m', [base], 0)
    expect(a.map((x) => x.key)).toEqual(['rzc|BTCUSD|5m|1|1000', 'rzc|BTCUSD|5m|1|1000|partial', 'rzc|BTCUSD|5m|1|1000|exit'])
    expect(a[1].requires).toBe('rzc|BTCUSD|5m|1|1000')
    expect(a[2].requires).toBe('rzc|BTCUSD|5m|1|1000')
    expect(a[0].caption).toContain('stop 95.00')
    expect(a[2].caption).toContain('pts')
  })

  it('posts nothing already handled before sinceTime', () => {
    expect(rzConfirmAlerts('BTCUSD', '5m', [base], 3_000)).toHaveLength(0)
  })

  it('live stop: fires on the touch, with the same key as the candle-close stop', () => {
    const open: RzConfirmTrade = { ...base, partialT: null, partialPx: null, exitT: null, exitPx: null, exitReason: null }
    const live = { time: 1_500, open: 100, high: 101, low: 94, close: 96, volume: 0 }
    const a = rzConfirmLiveStops('BTCUSD', '5m', [open], live, 1_600)
    expect(a).toHaveLength(1)
    expect(a[0].key).toBe('rzc|BTCUSD|5m|1|1000|exit')
    expect(a[0].caption).toContain('stop hit at 95.00')
    expect(rzConfirmLiveStops('BTCUSD', '5m', [open], { ...live, low: 99 }, 1_600)).toHaveLength(0)
  })
})
