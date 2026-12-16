// "Bulb MTF Alert V3" — Indicators-menu entry for the Bulb & Arrow top-down setup:
//   1. aligned bulb: bulb + triangle on the same candle on 1H, 2H and 4H at a 1H close  → alert
//   2. a same-side 1H RSI-SMA arrow within 3 candles                                    → alert, entry
//   3. exit at the next 1H bulb                                                         → alert
// Works on any chart of 1H or lower (it rebuilds 1H / 2H / 4H from the chart's candles). Only completed
// 1H candles are used, so markers don't repaint. Weekends (Fri 17:00 – Sun 18:00 New York) are skipped.
// Alerts are in-app (notification + toast + sound) while the chart is open.
// Math: src/overlays/bulbMtfModel.ts. Research: research/bulb-mtf-study.ts.

import type { Candle, IndicatorDef, IndicatorParam } from '../../src/index'
import type { Converters } from '../../src/drawings/types'
import type { StrategyTrade } from '../../src/strategy/types'
import { INTERVAL_MS, type Interval } from '../../src/core/types'
import { BULB_MTF_DEFAULTS, computeBulbMtf, type BulbMtfOptions, type BulbMtfResult, type BulbMtfSetup, type BulbMtfTrade, type Side } from '../../src/overlays/bulbMtfModel'
import type { CanvasIndicatorContext } from './shankyCombo'
import { candleSig, fmtPrice, makeMemo, type Rect } from './canvasPlot'
import { askNotificationPermissionOnce, fireSignalAlert } from './signalAlert'

const D = BULB_MTF_DEFAULTS
const num = (key: string, label: string, def: number, group: string, min?: number, max?: number, step?: number): IndicatorParam => ({ key, label, default: def, min, max, step, group })
const toggle = (key: string, label: string, def: boolean, group: string): IndicatorParam => ({ key, label, default: def ? 1 : 0, toggle: true, group })
const opts = (key: string, label: string, def: number, group: string, list: [number, string][]): IndicatorParam => ({ key, label, default: def, group, options: list.map(([value, l]) => ({ value, label: l })) })

const G_SET = 'Setup'
const G_ALERT = 'Alerts (fire on the 1H close)'
const G_SHOW = 'Display'
const HTF_LIST: [number, string][] = [
  [0, 'Off'],
  [120, '2H'],
  [180, '3H'],
  [240, '4H'],
  [360, '6H'],
]

export const bulbMtf: IndicatorDef = {
  id: 'bulb_mtf_alert',
  label: 'Bulb MTF Alert V3 (4H + 2H + 1H bulb → 1H arrow)',
  shortLabel: 'Bulb MTF V3',
  placement: 'overlay',
  params: [
    opts('htf1', 'Higher timeframe 1', D.htf1Min, G_SET, HTF_LIST),
    opts('htf2', 'Higher timeframe 2', D.htf2Min, G_SET, HTF_LIST),
    num('confirmBars', '1H candles allowed for the arrow', D.confirmBars, G_SET, 1, 12, 1),
    toggle('stopExits', 'Exit at the stop (swing high / low) too', D.stopExits, G_SET),
    toggle('excludeWeekend', 'Skip weekends (Fri 17:00 – Sun 18:00 NY)', D.excludeWeekend, G_SET),
    num('overbought', 'Overbought (RSI ≥)', D.overbought, G_SET, 50, 100, 1),
    num('oversold', 'Oversold (RSI ≤)', D.oversold, G_SET, 0, 50, 1),

    toggle('alertSetup', 'Aligned bulb (setup)', true, G_ALERT),
    toggle('alertConfirm', '1H arrow confirmed (entry)', true, G_ALERT),
    toggle('alertExit', 'Exit (next 1H bulb / stop)', true, G_ALERT),
    toggle('alertSound', 'Play sound', true, G_ALERT),

    toggle('showSetups', 'Aligned bulbs', true, G_SHOW),
    toggle('showMissed', 'Also setups without an arrow (faded)', true, G_SHOW),
    toggle('showTrades', 'Entries, stop and exits', true, G_SHOW),
    toggle('table', 'Top-down table', true, G_SHOW),
    toggle('stats', 'Results box', true, G_SHOW),
  ],
  compute: () => [],
}

interface Display {
  showSetups: boolean
  showMissed: boolean
  showTrades: boolean
  table: boolean
  stats: boolean
}

export interface BulbMtfModel {
  display: Display
  opts: BulbMtfOptions
  result: BulbMtfResult
  /** Chart interval is above 1H — nothing can be computed. */
  tooHigh: boolean
  chartMs: number
}

const memo = makeMemo<BulbMtfModel>()
const alertSeen = new Map<string, number>() // chart → last 1H close processed for alerts

export function computeBulbMtfModel(candles: Candle[], p: Record<string, number>, ctx: CanvasIndicatorContext): BulbMtfModel {
  const key = `${ctx.symbol}|${ctx.interval}`
  const model = memo(key, candleSig(candles, p), () => build(candles, p, ctx))
  runAlerts(model, p, ctx)
  return model
}

function build(candles: Candle[], p: Record<string, number>, ctx: CanvasIndicatorContext): BulbMtfModel {
  const n = (k: string, d: number): number => (Number.isFinite(p[k]) ? p[k] : d)
  const b = (k: string, d: boolean): boolean => (p[k] === undefined ? d : p[k] !== 0)
  const o: BulbMtfOptions = {
    ...D,
    htf1Min: n('htf1', D.htf1Min),
    htf2Min: n('htf2', D.htf2Min),
    confirmBars: Math.max(1, Math.round(n('confirmBars', D.confirmBars))),
    stopExits: b('stopExits', D.stopExits),
    excludeWeekend: b('excludeWeekend', D.excludeWeekend),
    overbought: n('overbought', D.overbought),
    oversold: n('oversold', D.oversold),
  }
  const chartMs = INTERVAL_MS[ctx.interval as Interval] ?? 60_000
  const tooHigh = chartMs > o.baseMin * 60_000
  const empty: BulbMtfResult = { hours: [], setups: [], trades: [], state: [], shortHistory: true }
  return {
    opts: o,
    chartMs,
    tooHigh,
    result: tooHigh ? empty : computeBulbMtf(candles, o, true),
    display: { showSetups: b('showSetups', true), showMissed: b('showMissed', true), showTrades: b('showTrades', true), table: b('table', true), stats: b('stats', true) },
  }
}

const sideWord = (s: number): string => (s > 0 ? 'LONG' : 'SHORT')
const bulbWord = (d: number): string => (d > 0 ? 'TOP (red)' : 'BOTTOM (green)')
const tfs = (m: BulbMtfModel): string => m.result.state.map((s) => s.label).join(' + ')

// Alerts fire once per new 1H close (the first look at a chart only primes, so history never alerts).
function runAlerts(m: BulbMtfModel, p: Record<string, number>, ctx: CanvasIndicatorContext): void {
  const want = { setup: p.alertSetup !== 0, confirm: p.alertConfirm !== 0, exit: p.alertExit !== 0 }
  if (m.tooHigh || (!want.setup && !want.confirm && !want.exit)) return
  const h = m.result.hours
  if (!h.length) return
  const lastClose = h[h.length - 1].time + m.opts.baseMin * 60_000
  const key = `${ctx.symbol}|${ctx.interval}`
  const seen = alertSeen.get(key)
  alertSeen.set(key, Math.max(seen ?? 0, lastClose))
  if (seen === undefined || seen >= lastClose) return
  const fresh = (t: number | null): boolean => t !== null && t > seen && t <= lastClose
  const sound = p.alertSound !== 0
  const title = `Bulb MTF V3 · ${ctx.symbol}`
  askNotificationPermissionOnce()
  if (want.setup) {
    for (const s of m.result.setups) {
      if (!fresh(s.time)) continue
      fireSignalAlert(title, `Aligned ${bulbWord(s.dir)} bulb on ${tfs(m)} at ${fmtPrice(s.price)} — watch for a 1H ${s.dir > 0 ? 'sell' : 'buy'} arrow in the next ${m.opts.confirmBars} candles`, sound)
    }
  }
  for (const t of m.result.trades) {
    if (want.confirm && fresh(t.entryTime)) fireSignalAlert(title, `1H ${t.side > 0 ? 'buy' : 'sell'} arrow confirmed — ${sideWord(t.side)} at ${fmtPrice(t.entry)}, stop ${fmtPrice(t.stop)}, exit at the next 1H bulb`, sound)
    if (want.exit && t.exitPrice !== null && fresh(t.exitTime)) {
      const pnl = (t.exitPrice - t.entry) * t.side
      fireSignalAlert(title, `${sideWord(t.side)} closed (${t.exitReason}) at ${fmtPrice(t.exitPrice)}: ${pnl >= 0 ? '+' : '−'}${fmtPrice(Math.abs(pnl))}`, sound)
    }
  }
}

/** Index of the last chart candle that starts before `t` (binary search); −1 if none. */
function idxBefore(candles: Candle[], t: number): number {
  let lo = 0
  let hi = candles.length - 1
  let ans = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (candles[mid].time < t) {
      ans = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return ans
}

export function bulbMtfTrades(model: unknown): StrategyTrade[] {
  const m = model as BulbMtfModel
  // times of the chart candle that closes the 1H bar, so the tester lines up with the chart
  return m.result.trades.map((t) => ({
    side: t.side > 0 ? 'long' : 'short',
    entryTime: t.entryTime - m.chartMs,
    entryPrice: t.entry,
    exitTime: t.exitTime === null ? null : t.exitReason === 'Stop' ? t.exitTime : t.exitTime - m.chartMs,
    exitPrice: t.exitPrice,
    exitReason: t.exitReason ?? undefined,
    stop: t.stop,
  }))
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------
const C = {
  up: '#3eff3b',
  down: '#ff3b3b',
  long: '#089981',
  short: '#f23645',
  muted: '#9598a1',
  text: '#d1d4dc',
  amber: '#ff9800',
  bg: 'rgba(19, 23, 34, 0.88)',
}
const FONT = "600 10px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"
const SMALL = "600 9px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"

function arrow(g: CanvasRenderingContext2D, x: number, y: number, up: boolean, color: string): void {
  const d = up ? 1 : -1
  g.fillStyle = color
  g.beginPath()
  g.moveTo(x, y)
  g.lineTo(x - 6, y + d * 8)
  g.lineTo(x - 2, y + d * 8)
  g.lineTo(x - 2, y + d * 16)
  g.lineTo(x + 2, y + d * 16)
  g.lineTo(x + 2, y + d * 8)
  g.lineTo(x + 6, y + d * 8)
  g.closePath()
  g.fill()
}

function tag(g: CanvasRenderingContext2D, text: string, x: number, y: number, color: string, above: boolean): void {
  g.font = SMALL
  const w = g.measureText(text).width + 8
  const h = 14
  const top = above ? y - h : y
  g.fillStyle = color
  g.beginPath()
  g.roundRect(x - w / 2, top, w, h, 3)
  g.fill()
  g.fillStyle = '#fff'
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.fillText(text, x, top + h / 2 + 0.5)
}

function box(g: CanvasRenderingContext2D, rows: { text: string; color: string }[], xRight: number, y: number): number {
  g.font = FONT
  const w = Math.max(...rows.map((q) => g.measureText(q.text).width)) + 16
  const h = rows.length * 15 + 8
  const x0 = xRight - w
  g.fillStyle = C.bg
  g.beginPath()
  g.roundRect(x0, y, w, h, 5)
  g.fill()
  g.textAlign = 'left'
  g.textBaseline = 'middle'
  rows.forEach((q, k) => {
    g.fillStyle = q.color
    g.fillText(q.text, x0 + 8, y + 11 + k * 15)
  })
  return h
}

const sideTxt = (s: Side): string => (s === 1 ? 'top' : s === -1 ? 'bottom' : '—')
const sideCol = (s: Side): string => (s === 1 ? C.down : s === -1 ? C.up : C.muted)

export function drawBulbMtf(g: CanvasRenderingContext2D, conv: Converters, rect: Rect, candles: Candle[], model: BulbMtfModel, _ctx: CanvasIndicatorContext): void {
  if (candles.length < 2) return
  const { result: r, display: s, opts: o } = model
  const baseMs = o.baseMin * 60_000
  const t0 = conv.xToTime(rect.x - 80)
  const t1 = conv.xToTime(rect.x + rect.width + 80)
  // chart candle that closes the 1H bar starting at `barTime`
  const closeIdx = (barTime: number): number => idxBefore(candles, barTime + baseMs)
  const X = (i: number): number => conv.timeToX(candles[i].time)
  const Y = (v: number): number => conv.priceToY(v)

  g.save()
  g.beginPath()
  g.rect(rect.x, rect.y, rect.width, rect.height)
  g.clip()

  if (s.showSetups && !model.tooHigh) {
    for (const st of r.setups) {
      if (st.barTime + baseMs < t0 || st.barTime > t1) continue
      const missed = st.status !== 'confirmed' && st.status !== 'waiting'
      if (missed && !s.showMissed) continue
      const i = closeIdx(st.barTime)
      if (i < 0) continue
      drawSetup(g, X(i), Y(st.price), st, missed)
    }
  }

  if (s.showTrades && !model.tooHigh) {
    for (const t of r.trades) {
      const exitBar = t.exitBarTime ?? Infinity
      if (exitBar + baseMs < t0 || t.entryBarTime > t1) continue
      drawTrade(g, rect, candles, t, closeIdx, X, Y)
    }
  }
  g.restore()

  let y = rect.y + 8
  const xr = rect.x + rect.width - 70
  if (s.table) y += drawTable(g, model, xr, y) + 6
  if (s.stats && !model.tooHigh) drawStats(g, r, xr, y)
}

function drawSetup(g: CanvasRenderingContext2D, x: number, y: number, st: BulbMtfSetup, missed: boolean): void {
  const top = st.dir > 0
  g.globalAlpha = missed ? 0.35 : 1
  const cy = top ? y - 12 : y + 12
  g.fillStyle = top ? C.down : C.up
  g.beginPath()
  g.arc(x, cy, 6, 0, Math.PI * 2)
  g.fill()
  g.strokeStyle = '#fff'
  g.lineWidth = 1
  g.stroke()
  tag(g, missed ? `MTF ${st.status}` : 'MTF bulb', x, top ? cy - 9 : cy + 9, top ? 'rgba(242,54,69,0.85)' : 'rgba(8,153,129,0.85)', top)
  g.globalAlpha = 1
}

function drawTrade(
  g: CanvasRenderingContext2D,
  rect: Rect,
  candles: Candle[],
  t: BulbMtfTrade,
  closeIdx: (barTime: number) => number,
  X: (i: number) => number,
  Y: (v: number) => number,
): void {
  const ei = closeIdx(t.entryBarTime)
  if (ei < 0) return
  const xi = t.exitBarTime === null ? -1 : t.exitReason === 'Stop' ? idxBefore(candles, t.exitBarTime + 1) : closeIdx(t.exitBarTime)
  const xE = X(ei)
  const xX = xi >= 0 ? X(xi) : rect.x + rect.width
  const long = t.side > 0
  const col = long ? C.long : C.short
  const c = candles[ei]
  if (long) arrow(g, xE, Y(c.low) + 6, true, C.long)
  else arrow(g, xE, Y(c.high) - 6, false, C.short)
  tag(g, `${long ? 'BUY' : 'SELL'} ${fmtPrice(t.entry)}`, xE, long ? Y(c.low) + 48 : Y(c.high) - 48, col, !long)
  // entry and stop lines until the exit (or the right edge while open)
  g.lineWidth = 1
  g.strokeStyle = col
  g.setLineDash([])
  g.beginPath()
  g.moveTo(xE, Y(t.entry))
  g.lineTo(xX, Y(t.entry))
  g.stroke()
  g.strokeStyle = C.amber
  g.setLineDash([4, 3])
  g.beginPath()
  g.moveTo(xE, Y(t.stop))
  g.lineTo(xX, Y(t.stop))
  g.stroke()
  g.setLineDash([])
  g.font = SMALL
  g.fillStyle = C.amber
  g.textAlign = 'left'
  g.textBaseline = 'bottom'
  g.fillText(`stop ${fmtPrice(t.stop)}`, xE + 4, Y(t.stop) - 1)
  if (t.exitPrice !== null && xi >= 0) {
    const pnl = (t.exitPrice - t.entry) * t.side
    const yX = Y(t.exitPrice)
    g.strokeStyle = pnl >= 0 ? C.long : C.short
    g.lineWidth = 2
    g.beginPath()
    g.moveTo(xX - 4, yX - 4)
    g.lineTo(xX + 4, yX + 4)
    g.moveTo(xX + 4, yX - 4)
    g.lineTo(xX - 4, yX + 4)
    g.stroke()
    tag(g, `${t.exitReason === 'Stop' ? 'Stop' : 'Exit'} ${pnl >= 0 ? '+' : '−'}${fmtPrice(Math.abs(pnl))}`, xX, yX - 7, pnl >= 0 ? C.long : C.short, true)
  }
}

function drawTable(g: CanvasRenderingContext2D, m: BulbMtfModel, xr: number, y: number): number {
  if (m.tooHigh) return box(g, [{ text: 'Bulb MTF V3: use a 1H or lower chart', color: C.amber }], xr, y)
  const r = m.result
  const rows: { text: string; color: string }[] = [{ text: 'Bulb MTF V3   bulb · triangle · RSI7 · on candle', color: C.muted }]
  for (const s of r.state) {
    const on = s.onCandle === 1 ? '● top' : s.onCandle === -1 ? '● bottom' : '—'
    rows.push({ text: `${s.label.padEnd(3)}  ${sideTxt(s.bulb)} · ${sideTxt(s.tri)} · ${Number.isFinite(s.rsi) ? s.rsi.toFixed(1) : '—'} · ${on}`, color: s.onCandle ? sideCol(s.onCandle) : C.text })
  }
  rows.push(statusRow(m))
  if (r.shortHistory) rows.push({ text: 'Short history: scroll left to load more', color: C.amber })
  return box(g, rows, xr, y)
}

function statusRow(m: BulbMtfModel): { text: string; color: string } {
  const r = m.result
  const open = r.trades.find((t) => t.exitPrice === null)
  if (open) return { text: `In ${sideWord(open.side)} from ${fmtPrice(open.entry)} — exit at the next 1H bulb`, color: open.side > 0 ? C.long : C.short }
  const last = r.setups[r.setups.length - 1]
  if (last && last.status === 'waiting') {
    const at = r.hours.findIndex((h) => h.time === last.barTime)
    const left = m.opts.confirmBars - (r.hours.length - 1 - at)
    return { text: `Aligned ${last.dir > 0 ? 'top' : 'bottom'} — wait for a 1H ${last.dir > 0 ? 'sell' : 'buy'} arrow (${Math.max(0, left)} left)`, color: C.amber }
  }
  return { text: 'No setup — wait for bulb + triangle on all TFs', color: C.muted }
}

function drawStats(g: CanvasRenderingContext2D, r: BulbMtfResult, xr: number, y: number): void {
  const done = r.trades.filter((t) => t.exitPrice !== null)
  const pnl = done.map((t) => (t.exitPrice! - t.entry) * t.side)
  const wins = pnl.filter((v) => v > 0).length
  const total = pnl.reduce((a, b) => a + b, 0)
  const sgn = (v: number): string => `${v >= 0 ? '+' : '−'}${fmtPrice(Math.abs(v))}`
  const rows = [
    {
      text: done.length ? `Trades ${done.length} · win ${Math.round((100 * wins) / done.length)}% · total ${sgn(total)} · avg ${sgn(total / done.length)}` : 'Trades: none on this history',
      color: C.text,
    },
    { text: `Setups ${r.setups.length} · ${r.setups.filter((x) => x.status === 'confirmed').length} got an arrow · before fees`, color: C.muted },
    { text: 'Study (gold 1y): ~2 trades/month, small sample — not a proven edge', color: C.muted },
  ]
  box(g, rows, xr, y)
}
