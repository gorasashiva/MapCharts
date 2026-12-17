// Telegram text for the lower-timeframe RZ trades (src/overlays/rzConfirmModel.ts): one message for every stage of a
// trade once it has entered: the entry, the 50% exit on the opposite bulb, the final exit on the opposite RZ + arrow,
// and a stop, posted as soon as the live price reaches it. Pure: the caller passes the candles and the clock.

import type { Candle } from '../core/types'
import type { RzConfirmTrade } from '../overlays/rzConfirmModel.ts'
import { emptyScene } from './detect.ts'
import type { Alert, BotSymbol } from './types.ts'

const px = (v: number) => v.toFixed(2)
const sideWord = (s: 1 | -1) => (s === 1 ? 'BUY' : 'SELL')
const keyOf = (symbol: BotSymbol, tf: string, t: RzConfirmTrade) => `rzc|${symbol}|${tf}|${t.side}|${t.entryT}`

/** Points of one trade so far, per one unit: 50% at the bulb if taken, the rest at `exitPx` (or 100% if no bulb). */
function pointsAt(t: RzConfirmTrade, exitPx: number): number {
  const half = t.partialPx === null ? 0 : 0.5 * (t.partialPx - t.entry) * t.side
  const rest = (t.partialPx === null ? 1 : 0.5) * (exitPx - t.entry) * t.side
  return half + rest
}

function alert(symbol: BotSymbol, tf: string, t: RzConfirmTrade, key: string, time: number, headline: string, text: string, requires?: string): Alert {
  return {
    key,
    kind: 'rzarrow',
    symbol,
    tf,
    side: t.side,
    time,
    headline,
    caption: text,
    simple: text,
    scene: emptyScene([], tf),
    textOnly: true,
    ...(requires ? { requires } : {}),
  }
}

/** Entry, 50% exit, final exit and stop messages for every trade whose event time is after `sinceTime`. */
export function rzConfirmAlerts(symbol: BotSymbol, tf: string, trades: RzConfirmTrade[], sinceTime: number): Alert[] {
  const out: Alert[] = []
  for (const t of trades) {
    const base = keyOf(symbol, tf, t)
    const cpr = t.cprLevel === null ? 'CPR filter off' : `label on CPR ${px(t.cprLevel)}`
    if (t.entryT > sinceTime) {
      out.push(alert(symbol, tf, t, base, t.entryT, `${sideWord(t.side)} · ${symbol} ${tf} RZ + arrow`,
        `${sideWord(t.side)} ${symbol} ${tf} · entry ${px(t.entry)} · stop ${px(t.stop)} (RZ swing) · ${cpr}. ` +
        `Plan: 50% out at the next opposite ${tf} bulb, the rest at the opposite RZ + arrow or the stop.`))
    }
    if (t.partialT !== null && t.partialPx !== null && t.partialT > sinceTime) {
      out.push(alert(symbol, tf, t, `${base}|partial`, t.partialT, `${sideWord(t.side)} · 50% out`,
        `${sideWord(t.side)} ${symbol} ${tf} · 50% out at ${px(t.partialPx)} (opposite bulb) · ` +
        `${pointsAt(t, t.partialPx).toFixed(2)} pts so far · remaining 50% open, stop ${px(t.stop)}`, base))
    }
    if (t.exitT !== null && t.exitPx !== null && t.exitT > sinceTime) {
      const rest = t.exitReason === 'stop'
        ? `stop hit at ${px(t.stop)}${t.partialPx === null ? ' (full position)' : ' (remaining 50%)'}`
        : `opposite RZ + arrow, closed at ${px(t.exitPx)}`
      out.push(alert(symbol, tf, t, `${base}|exit`, t.exitT, `${sideWord(t.side)} exit · ${tf}`,
        `${sideWord(t.side)} ${symbol} ${tf} · ${rest} · trade ${pointsAt(t, t.exitPx).toFixed(2)} pts`, base))
    }
  }
  return out.sort((a, b) => a.time - b.time)
}

/**
 * Stop messages as soon as the live price reaches an open trade's stop (not only at the candle close). `live` = the
 * newest 5m candle, usually still forming. Same key as the close-time stop, so the stop is never sent twice.
 */
export function rzConfirmLiveStops(symbol: BotSymbol, tf: string, open: RzConfirmTrade[], live: Candle | undefined, now: number): Alert[] {
  if (!live) return []
  const out: Alert[] = []
  for (const t of open) {
    if (live.time < t.entryT) continue
    if (t.side === 1 ? live.low > t.stop : live.high < t.stop) continue
    const rest = t.partialPx === null ? '(full position)' : '(remaining 50%)'
    out.push(alert(symbol, tf, t, `${keyOf(symbol, tf, t)}|exit`, now, `${sideWord(t.side)} exit · ${tf}`,
      `${sideWord(t.side)} ${symbol} ${tf} · stop hit at ${px(t.stop)} ${rest} · trade ${pointsAt(t, t.stop).toFixed(2)} pts`, keyOf(symbol, tf, t)))
  }
  return out
}
