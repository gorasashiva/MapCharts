// "⭐ Probable Profit setup": SUPER INDIBOT alerts on ETH and BTC that fire in the day-and-time slots where the
// bot's own posted alerts were profitable after charges in the Dec 6–26 2026 replay (79% of 24 trades won).
// Times are India time (IST), by the signal bar's close, i.e. when the alert is posted.

import type { BotSymbol } from './types.ts'

export const PROBABLE_PROFIT_TAG = '⭐ Probable Profit setup'

/** Symbols the slots were measured on (gold did not hold up in the same slots). */
const SYMBOLS: ReadonlySet<BotSymbol> = new Set(['ETHUSD', 'BTCUSD'])

/** [weekday (0 = Sunday), from hour, to hour (exclusive)], IST. */
const SLOTS: ReadonlyArray<readonly [number, number, number]> = [
  [3, 18, 21], // Wed 18:00–21:00
  [5, 18, 21], // Fri 18:00–21:00
  [5, 3, 6], // Fri 03:00–06:00
  [1, 12, 15], // Mon 12:00–15:00
  [0, 6, 9], // Sun 06:00–09:00
]

const IST_MS = 5.5 * 3_600_000

/** Whether an alert for `symbol` posted at `closedAt` (ms) falls in one of the slots. */
export function isProbableProfit(symbol: BotSymbol, closedAt: number): boolean {
  if (!SYMBOLS.has(symbol)) return false
  const ist = new Date(closedAt + IST_MS)
  const day = ist.getUTCDay()
  const hour = ist.getUTCHours()
  return SLOTS.some(([d, from, to]) => d === day && hour >= from && hour < to)
}
