// When the bot may post. Gold's market is closed at weekends, so its signals are limited to Monday to Friday;
// BTC and ETH trade every day. Days are counted in one time zone (IST by default, the convention used for the
// gold studies), not in UTC. Pure: the caller passes the time.

import type { BotSymbol } from './types.ts'

const NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

/** Day of the week in `timeZone` at `ms`: 0 = Monday … 6 = Sunday. */
export function weekdayIn(ms: number, timeZone: string): number {
  const name = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(new Date(ms))
  return NAMES.indexOf(name)
}

/** True when `symbol` may be posted at `now`: symbols in `weekdaysOnly` only on Monday to Friday. */
export function canPost(symbol: BotSymbol, now: number, weekdaysOnly: BotSymbol[], timeZone: string): boolean {
  return !weekdaysOnly.includes(symbol) || weekdayIn(now, timeZone) <= 4
}
