// SUPER INDIBOT results: each posted signal is treated as a trade that is held until the next posted signal, so
// its result is the price move from one signal's entry to the next one's (before fees). Used for the daily
// summary message. Pure: the caller passes candles and times.

import type { Candle } from '../core/types'
import { computeSuperIndibot, SUPER_INDIBOT_DEFAULTS } from '../overlays/superIndibotModel.ts'
import { barClose, esc, fmtDiff, fmtPct, fmtPrice, fmtTime } from './format.ts'
import { SYMBOL_INFO, TF_SECONDS, type BotSymbol } from './types.ts'

/** Whether a signal whose bar closed at `closedAt` was posted (gold is posted Monday to Friday only). */
export type Postable = (closedAt: number) => boolean

export interface SignalTrade {
  side: 1 | -1
  entry: number
  /** Signal bar open time (ms). */
  time: number
  /** Signal bar close time (ms): when it was posted. */
  closedAt: number
  /** The next posted signal's entry and close time; null while the trade is still open. */
  exit: number | null
  exitAt: number | null
  /** side × (exit − entry); null while open. */
  points: number | null
}

/** Every posted SUPER INDIBOT signal in `candles` (closed bars), each closed by the next posted signal. */
export function indibotSignals(candles: Candle[], tf: string, postable: Postable = () => true): SignalTrade[] {
  const tfSec = TF_SECONDS[tf]
  const r = computeSuperIndibot(candles, SUPER_INDIBOT_DEFAULTS)
  const out: SignalTrade[] = []
  for (const t of r.trades) {
    const bar = candles[t.index]
    if (!bar || !Number.isFinite(t.stop)) continue
    const closedAt = barClose(bar.time, tfSec)
    if (!postable(closedAt)) continue
    const prev = out[out.length - 1]
    if (prev) {
      prev.exit = t.entry
      prev.exitAt = closedAt
      prev.points = prev.side * (t.entry - prev.entry)
    }
    out.push({ side: t.dir, entry: t.entry, time: bar.time, closedAt, exit: null, exitAt: null, points: null })
  }
  return out
}

// ---------------------------------------------------------------- daily summary ---------------------------------

export interface SymbolDay {
  symbol: BotSymbol
  tf: string
  /** Trades whose closing signal was posted inside the window. */
  closed: SignalTrade[]
  /** The trade still running at the end of the window, if any, and its move so far. */
  open: SignalTrade | null
  openPoints: number | null
  lastPrice: number | null
}

/** Results for one symbol / timeframe over (from, to]. `candles` must be closed bars. */
export function daySummary(symbol: BotSymbol, tf: string, candles: Candle[], from: number, to: number, postable: Postable = () => true): SymbolDay {
  const upTo = candles.filter((c) => barClose(c.time, TF_SECONDS[tf]) <= to)
  const trades = indibotSignals(upTo, tf, postable)
  const closed = trades.filter((t) => t.exitAt !== null && t.exitAt > from && t.exitAt <= to)
  const last = trades[trades.length - 1]
  const lastPrice = upTo.length ? upTo[upTo.length - 1].close : null
  const open = last && last.exit === null ? last : null
  return { symbol, tf, closed, open, openPoints: open && lastPrice !== null ? open.side * (lastPrice - open.entry) : null, lastPrice }
}

export interface DayTotals {
  won: number
  lost: number
  flat: number
  /** Percent of closed trades that made money; null when none closed. */
  winPct: number | null
  points: number
  best: number | null
  worst: number | null
}

export function totals(closed: SignalTrade[]): DayTotals {
  const pts = closed.map((t) => t.points ?? 0)
  const won = pts.filter((p) => p > 0).length
  const lost = pts.filter((p) => p < 0).length
  return {
    won,
    lost,
    flat: pts.length - won - lost,
    winPct: pts.length ? (won / pts.length) * 100 : null,
    points: pts.reduce((a, b) => a + b, 0),
    best: pts.length ? Math.max(...pts) : null,
    worst: pts.length ? Math.min(...pts) : null,
  }
}

/** The daily summary message (Telegram HTML, sent as a text message, whose limit is 4096 characters). */
export function captionSummary(days: SymbolDay[], from: number, to: number): string {
  const lines = [`📊 <b>SUPER INDIBOT — daily results</b>`, `${fmtTime(from)} → ${fmtTime(to)}`]
  let allClosed = 0
  let allWon = 0
  for (const d of days) {
    lines.push('', `<b>${esc(SYMBOL_INFO[d.symbol].name)}</b> · ${esc(d.tf)}`)
    const t = totals(d.closed)
    allClosed += d.closed.length
    allWon += t.won
    if (!d.closed.length) lines.push('No signals closed.')
    else {
      lines.push(
        `Signals closed: <b>${d.closed.length}</b> · ✅ ${t.won} profitable · ❌ ${t.lost} lost${t.flat ? ` · ${t.flat} flat` : ''}`,
        `Win rate: <b>${Math.round(t.winPct ?? 0)}%</b>`,
        `Points captured: <b>${fmtDiff(d.symbol, t.points)}</b>${d.lastPrice ? ` (${fmtPct(t.points, d.lastPrice)})` : ''}`,
        `Best ${fmtDiff(d.symbol, t.best ?? 0)} · worst ${fmtDiff(d.symbol, t.worst ?? 0)}`,
      )
    }
    if (d.open && d.openPoints !== null) {
      lines.push(`Open: ${d.open.side > 0 ? 'BUY' : 'SELL'} @ <code>${fmtPrice(d.symbol, d.open.entry)}</code> since ${fmtTime(d.open.closedAt)} · now ${fmtDiff(d.symbol, d.openPoints)}`)
    }
  }
  if (days.length > 1 && allClosed) lines.push('', `All markets: ${allWon}/${allClosed} profitable (${Math.round((allWon / allClosed) * 100)}%)`)
  lines.push('', '<i>Each signal is held until the next signal; points are the price move between them, before fees.</i>')
  return lines.join('\n')
}

// ---------------------------------------------------------------- schedule --------------------------------------

/** Local wall-clock parts of `ms` in `timeZone`. */
function partsIn(ms: number, timeZone: string): { y: number; m: number; d: number; hh: number; mm: number } {
  const f = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]))
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), hh: Number(p.hour), mm: Number(p.minute) }
}

/** UTC ms of wall-clock y-m-d hh:mm in `timeZone` (daylight saving handled). Day overflow (d = 0, 32) rolls over. */
export function zonedToUtc(y: number, m: number, d: number, hh: number, mm: number, timeZone: string): number {
  const wall = Date.UTC(y, m - 1, d, hh, mm)
  let guess = wall
  for (let i = 0; i < 3; i++) {
    const p = partsIn(guess, timeZone)
    const offset = Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm) - Math.floor(guess / 60_000) * 60_000
    guess = wall - offset
  }
  return guess
}

export interface SummaryWindow {
  /** State key, one per local date, so each day's summary is sent once. */
  key: string
  from: number
  to: number
}

/**
 * The summary due at `now`, if any: from the scheduled time today (in `timeZone`) until `graceMs` after it, so a
 * slow poll or a short restart still sends it, but a long outage does not post a stale one hours later.
 */
export function summaryDue(now: number, at: { time: string; timeZone: string }, graceMs = 30 * 60_000): SummaryWindow | null {
  const [hh, mm] = at.time.split(':').map(Number)
  const p = partsIn(now, at.timeZone)
  const to = zonedToUtc(p.y, p.m, p.d, hh, mm, at.timeZone)
  if (now < to || now >= to + graceMs) return null
  const from = zonedToUtc(p.y, p.m, p.d - 1, hh, mm, at.timeZone)
  const date = `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`
  return { key: `summary|${date}`, from, to }
}

/** The 24 hours ending at `now`, for a summary asked for by hand (--summary). */
export function summaryEndingAt(now: number): SummaryWindow {
  return { key: `summary|manual|${now}`, from: now - 24 * 3600_000, to: now }
}
