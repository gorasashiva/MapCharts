// "SMC Top-Down" — Indicators-menu entry: textbook market structure (swing + internal BOS / CHoCH,
// HH / HL / LH / LL), liquidity sweeps, equal highs / lows, 3-candle FVGs, higher-timeframe bias with
// premium / discount, and the top-down setup (HTF bias → sweep → internal break → FVG retrace) with
// its trades for the Strategy Tester. Weekends are ignored (Fri 17:00 – Sun 18:00 New York by default).
// Math: src/overlays/smcTopDownModel.ts. Drawn through the canvas-indicator hook (see CanvasSource in
// custom-indicators.ts); computed from the chart's own candles with no look-ahead.
// Research on gold: research/smc-topdown-study.ts.

import type { Candle, IndicatorDef, IndicatorParam } from '../../src/index'
import type { Converters } from '../../src/drawings/types'
import type { StrategyTrade } from '../../src/strategy/types'
import { SMC_DEFAULTS, computeSmcTopDown, type SmcOptions, type SmcResult, type SmcTrade } from '../../src/overlays/smcTopDownModel'
import type { CanvasIndicatorContext } from './shankyCombo'

type Rect = { x: number; y: number; width: number; height: number }

const D = SMC_DEFAULTS
const num = (key: string, label: string, def: number, group: string, min?: number, max?: number, step?: number): IndicatorParam => ({ key, label, default: def, min, max, step, group })
const toggle = (key: string, label: string, def: boolean, group: string): IndicatorParam => ({ key, label, default: def ? 1 : 0, toggle: true, group })
const opts = (key: string, label: string, def: number, group: string, list: [number, string][]): IndicatorParam => ({ key, label, default: def, group, options: list.map(([value, l]) => ({ value, label: l })) })

const G_ST = 'Structure'
const G_LQ = 'Liquidity (sweeps, EQH / EQL)'
const G_FVG = 'Fair value gaps'
const G_HTF = 'Top-down (higher timeframes)'
const G_SET = 'Setup & Strategy Tester'
const G_SHOW = 'Display'

const TF_LIST: [number, string][] = [
  [0, 'Off'],
  [15, '15m'],
  [30, '30m'],
  [60, '1h'],
  [120, '2h'],
  [240, '4h'],
  [1440, 'Daily (NY 18:00)'],
]

export const smcTopDown: IndicatorDef = {
  id: 'smc_top_down',
  label: 'SMC Top-Down (BOS / CHoCH, sweeps, EQH / EQL, 3C FVG, HTF bias)',
  shortLabel: 'SMC Top-Down',
  placement: 'overlay',
  params: [
    num('swingLen', 'Swing structure: pivot bars each side', D.swingLen, G_ST, 2, 100, 1),
    num('internalLen', 'Internal structure: pivot bars each side', D.internalLen, G_ST, 1, 20, 1),
    toggle('showSwing', 'Swing BOS / CHoCH', true, G_ST),
    toggle('showInternal', 'Internal BOS / CHoCH (dashed)', true, G_ST),
    toggle('showLabels', 'HH / HL / LH / LL labels', true, G_ST),

    toggle('showSweeps', 'Liquidity sweeps', true, G_LQ),
    num('eqAtr', 'Equal highs / lows tolerance (× ATR)', D.eqAtr, G_LQ, 0.01, 1, 0.01),
    toggle('showEq', 'EQH / EQL', true, G_LQ),
    toggle('showTakenEq', 'Keep EQH / EQL that were taken', false, G_LQ),

    toggle('fvg3c', '3 same-colour candles only (3C FVG)', D.fvg3c, G_FVG),
    num('fvgMinAtr', 'Minimum gap (× ATR)', D.fvgMinAtr, G_FVG, 0, 3, 0.05),
    toggle('showFvg', 'Unmitigated FVGs', true, G_FVG),
    num('fvgKeep', 'FVGs shown (most recent)', 8, G_FVG, 1, 100, 1),
    toggle('showMitigated', 'Also mitigated FVGs (faded)', false, G_FVG),

    opts('htf1', 'HTF 1 (bias)', D.htf1Min, G_HTF, TF_LIST),
    num('htfSwingLen', 'HTF pivot bars each side', D.htfSwingLen, G_HTF, 2, 50, 1),
    opts('htf2', 'HTF 2 (confirmation)', D.htf2Min, G_HTF, TF_LIST),
    toggle('showHtf', 'HTF 1 structure (BOS / CHoCH)', true, G_HTF),
    toggle('showPd', 'Premium / discount of the HTF 1 range', true, G_HTF),
    toggle('table', 'Top-down bias table', true, G_HTF),

    opts('biasMode', 'Trade only with', D.biasMode, G_SET, [
      [0, 'No HTF filter'],
      [1, 'HTF 1 bias'],
      [2, 'HTF 1 + HTF 2 agree'],
    ]),
    toggle('requireSweep', 'Require a liquidity sweep first', D.requireSweep, G_SET),
    num('sweepWindow', 'Bars from sweep to break', D.sweepWindow, G_SET, 1, 100, 1),
    opts('breakMode', 'Confirming break (internal)', D.breakMode, G_SET, [
      [0, 'CHoCH only'],
      [1, 'CHoCH or BOS'],
    ]),
    opts('entryMode', 'Entry', D.entryMode, G_SET, [
      [0, 'Limit at FVG edge'],
      [1, 'Limit at FVG midpoint (CE)'],
      [2, 'Market at the break'],
    ]),
    num('expiry', 'Limit order life (bars)', D.expiry, G_SET, 1, 500, 1),
    num('stopBufAtr', 'Stop buffer beyond sweep (× ATR)', D.stopBufAtr, G_SET, 0, 3, 0.05),
    opts('targetMode', 'Target', D.targetMode, G_SET, [
      [0, 'Next opposing liquidity (≥ min R)'],
      [1, 'Fixed R'],
    ]),
    num('minRR', 'Min reward / risk for liquidity target', D.minRR, G_SET, 0.5, 10, 0.1),
    num('targetR', 'Fixed / fallback target (R)', D.targetR, G_SET, 0.5, 10, 0.1),
    toggle('premiumDiscount', 'Longs in discount, shorts in premium only', D.premiumDiscount, G_SET),
    opts('session', 'Session (New York time)', D.session, G_SET, [
      [0, 'All weekday hours'],
      [1, 'Killzones: London 02–05, NY 07–11'],
    ]),
    opts('weekend', 'Weekend excluded', D.weekend, G_SET, [
      [0, 'Fri 17:00 – Sun 18:00 New York'],
      [1, 'Saturday + Sunday (UTC)'],
      [2, 'None (keep weekends)'],
    ]),
    toggle('showTrades', 'Setups / trades', true, G_SET),

    toggle('shadeWeekend', 'Shade excluded weekend bars', true, G_SHOW),
    toggle('stats', 'Results box', true, G_SHOW),
  ],
  compute: () => [],
}

interface Display {
  showSwing: boolean
  showInternal: boolean
  showLabels: boolean
  showSweeps: boolean
  showEq: boolean
  showTakenEq: boolean
  showFvg: boolean
  fvgKeep: number
  showMitigated: boolean
  showHtf: boolean
  showPd: boolean
  table: boolean
  showTrades: boolean
  shadeWeekend: boolean
  stats: boolean
}

export interface SmcTopDownModel {
  display: Display
  opts: SmcOptions
  result: SmcResult
}

export function computeSmcTopDownModel(candles: Candle[], p: Record<string, number>, _ctx: CanvasIndicatorContext): SmcTopDownModel {
  const n = (k: string, d: number): number => (Number.isFinite(p[k]) ? p[k] : d)
  const b = (k: string, d: boolean): boolean => (p[k] === undefined ? d : p[k] !== 0)
  const o: SmcOptions = {
    ...D,
    swingLen: Math.max(2, Math.round(n('swingLen', D.swingLen))),
    internalLen: Math.max(1, Math.round(n('internalLen', D.internalLen))),
    eqAtr: Math.max(0.001, n('eqAtr', D.eqAtr)),
    fvg3c: b('fvg3c', D.fvg3c),
    fvgMinAtr: Math.max(0, n('fvgMinAtr', D.fvgMinAtr)),
    htfSwingLen: Math.max(1, Math.round(n('htfSwingLen', D.htfSwingLen))),
    htf1Min: n('htf1', D.htf1Min),
    htf2Min: n('htf2', D.htf2Min),
    biasMode: n('biasMode', D.biasMode),
    requireSweep: b('requireSweep', D.requireSweep),
    sweepWindow: Math.max(1, Math.round(n('sweepWindow', D.sweepWindow))),
    breakMode: n('breakMode', D.breakMode),
    entryMode: n('entryMode', D.entryMode),
    expiry: Math.max(1, Math.round(n('expiry', D.expiry))),
    stopBufAtr: Math.max(0, n('stopBufAtr', D.stopBufAtr)),
    targetMode: n('targetMode', D.targetMode),
    minRR: Math.max(0.1, n('minRR', D.minRR)),
    targetR: Math.max(0.1, n('targetR', D.targetR)),
    premiumDiscount: b('premiumDiscount', D.premiumDiscount),
    session: n('session', D.session),
    weekend: n('weekend', D.weekend),
  }
  return {
    opts: o,
    result: computeSmcTopDown(candles, o),
    display: {
      showSwing: b('showSwing', true),
      showInternal: b('showInternal', true),
      showLabels: b('showLabels', true),
      showSweeps: b('showSweeps', true),
      showEq: b('showEq', true),
      showTakenEq: b('showTakenEq', false),
      showFvg: b('showFvg', true),
      fvgKeep: Math.max(1, Math.round(n('fvgKeep', 8))),
      showMitigated: b('showMitigated', false),
      showHtf: b('showHtf', true),
      showPd: b('showPd', true),
      table: b('table', true),
      showTrades: b('showTrades', true),
      shadeWeekend: b('shadeWeekend', true),
      stats: b('stats', true),
    },
  }
}

export function smcTopDownTrades(model: unknown): StrategyTrade[] {
  return (model as SmcTopDownModel).result.trades.map((t) => ({
    side: t.dir === 1 ? 'long' : 'short',
    entryTime: t.entryTime,
    entryPrice: t.entry,
    exitTime: t.exitTime,
    exitPrice: t.exitPrice,
    exitReason: t.exitReason ?? undefined,
    stop: t.stop,
  }))
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------
const C = {
  up: '#089981',
  down: '#f23645',
  upRgb: '8, 153, 129',
  downRgb: '242, 54, 69',
  sweep: '#ff9800',
  eq: '#b39ddb',
  htf: '#2962ff',
  muted: '#9598a1',
  text: '#d1d4dc',
  bg: 'rgba(19, 23, 34, 0.88)',
  weekend: 'rgba(120, 123, 134, 0.08)',
  reward: 'rgba(8, 153, 129, 0.13)',
  risk: 'rgba(242, 54, 69, 0.13)',
  entry: 'rgba(209, 212, 220, 0.85)',
}
const FONT = "600 10px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"
const SMALL = "600 9px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"
const tfName = (m: number): string => (m >= 1440 ? 'D' : m >= 60 ? `${m / 60}H` : `${m}m`)
const signed = (v: number, d = 1): string => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}`
const fmtPrice = (p: number): string => (p >= 1000 ? p.toFixed(1) : p.toFixed(2))

function seg(g: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number, color: string, width = 1, dash: number[] = []): void {
  g.strokeStyle = color
  g.lineWidth = width
  g.setLineDash(dash)
  g.beginPath()
  g.moveTo(x1, y1)
  g.lineTo(x2, y2)
  g.stroke()
  g.setLineDash([])
}

function label(g: CanvasRenderingContext2D, s: string, x: number, y: number, color: string, above: boolean, font = SMALL, align: CanvasTextAlign = 'center'): void {
  g.font = font
  g.fillStyle = color
  g.textAlign = align
  g.textBaseline = above ? 'bottom' : 'top'
  g.fillText(s, x, above ? y - 2 : y + 2)
}

function pill(g: CanvasRenderingContext2D, x: number, y: number, s: string, bg: string): void {
  g.font = FONT
  const w = g.measureText(s).width + 10
  g.fillStyle = bg
  g.beginPath()
  g.roundRect(x - w, y - 8, w, 16, 3)
  g.fill()
  g.fillStyle = '#fff'
  g.textAlign = 'left'
  g.textBaseline = 'middle'
  g.fillText(s, x - w + 5, y + 0.5)
}

export function drawSmcTopDown(g: CanvasRenderingContext2D, conv: Converters, rect: Rect, candles: Candle[], model: SmcTopDownModel, _ctx: CanvasIndicatorContext): void {
  const n = candles.length
  if (n < 3) return
  const { display: s, result: r } = model
  const X = (i: number): number => conv.timeToX(candles[Math.max(0, Math.min(n - 1, i))].time)
  const Y = (p: number): number => Math.round(conv.priceToY(p)) + 0.5
  const barW = Math.abs(X(n - 1) - X(n - 2)) || 6
  const right = rect.x + rect.width
  const lower = (t: number): number => {
    let lo = 0
    let hi = n
    while (lo < hi) {
      const m = (lo + hi) >> 1
      if (candles[m].time < t) lo = m + 1
      else hi = m
    }
    return lo
  }
  const i0 = Math.max(0, lower(conv.xToTime(rect.x - barW)) - 1)
  const i1 = Math.min(n - 1, lower(conv.xToTime(right + barW)))
  const inView = (a: number, b: number): boolean => b >= i0 && a <= i1
  const xEnd = (i: number | null): number => (i === null ? right : X(i))
  const rgb = (dir: number): string => (dir === 1 ? C.upRgb : C.downRgb)

  g.save()
  g.beginPath()
  g.rect(rect.x, rect.y, rect.width, rect.height)
  g.clip()

  if (s.shadeWeekend) {
    g.fillStyle = C.weekend
    for (let i = i0; i <= i1; i++) if (r.weekend[i]) g.fillRect(X(i) - barW / 2, rect.y, barW + 0.5, rect.height)
  }

  // premium / discount of the current HTF 1 dealing range, from the later of its two swings
  const h1 = r.htf[0]
  if (h1 && s.showPd) {
    const hh = h1.rangeHigh[n - 1]
    const ll = h1.rangeLow[n - 1]
    if (Number.isFinite(hh) && Number.isFinite(ll) && hh > ll) {
      const sw = [...h1.swings].reverse()
      const from = Math.max(sw.find((w) => w.high && w.price === hh)?.idx ?? n - 1, sw.find((w) => !w.high && w.price === ll)?.idx ?? n - 1)
      const xa = Math.min(X(from), right - 40)
      const eq = (hh + ll) / 2
      g.fillStyle = `rgba(${C.downRgb}, 0.05)`
      g.fillRect(xa, Math.min(Y(hh), Y(eq)), right - xa, Math.abs(Y(eq) - Y(hh)))
      g.fillStyle = `rgba(${C.upRgb}, 0.05)`
      g.fillRect(xa, Math.min(Y(ll), Y(eq)), right - xa, Math.abs(Y(ll) - Y(eq)))
      seg(g, xa, Y(eq), right, Y(eq), C.muted, 1, [2, 3])
      label(g, `${tfName(h1.tfMin)} Premium`, right - 4, Y(hh), `rgb(${C.downRgb})`, false, SMALL, 'right')
      label(g, `${tfName(h1.tfMin)} Equilibrium`, right - 4, Y(eq), C.muted, true, SMALL, 'right')
      label(g, `${tfName(h1.tfMin)} Discount`, right - 4, Y(ll), `rgb(${C.upRgb})`, true, SMALL, 'right')
    }
  }

  if (s.showFvg) {
    const live = r.fvgs.filter((f) => f.mitigatedIdx === null).slice(-s.fvgKeep)
    const list = s.showMitigated ? [...r.fvgs.filter((f) => f.mitigatedIdx !== null && inView(f.idx - 2, f.mitigatedIdx)), ...live] : live
    for (const f of list) {
      const end = f.mitigatedIdx
      if (!inView(f.idx - 2, end ?? n - 1)) continue
      const xa = X(f.idx - 2) - barW / 2
      g.fillStyle = `rgba(${rgb(f.dir)}, ${end === null ? 0.16 : 0.06})`
      g.fillRect(xa, Math.min(Y(f.top), Y(f.bottom)), xEnd(end) - xa, Math.max(1, Math.abs(Y(f.bottom) - Y(f.top))))
      if (end === null) {
        const ce = Y((f.top + f.bottom) / 2)
        seg(g, xa, ce, right, ce, `rgba(${rgb(f.dir)}, 0.35)`, 1, [1, 3])
        label(g, model.opts.fvg3c ? '3C FVG' : 'FVG', xa + 2, Y(f.dir === 1 ? f.bottom : f.top), `rgba(${rgb(f.dir)}, 0.9)`, f.dir === -1, SMALL, 'left')
      }
    }
  }

  if (s.showEq) {
    for (const p of r.eqPools) {
      if (p.takenIdx !== null && !s.showTakenEq) continue
      if (!inView(p.idx1, p.takenIdx ?? n - 1)) continue
      const y = Y(p.level)
      seg(g, X(p.idx1), y, xEnd(p.takenIdx), y, C.eq, 1, [1, 2])
      label(g, p.high ? 'EQH' : 'EQL', (X(p.idx1) + X(p.idx2)) / 2, y, C.eq, p.high)
    }
  }

  if (h1 && s.showHtf) {
    for (const e of h1.breaks) {
      if (!inView(e.fromIdx, e.idx)) continue
      const y = Y(e.level)
      seg(g, X(e.fromIdx), y, X(e.idx), y, C.htf, 2)
      label(g, `${tfName(h1.tfMin)} ${e.kind}`, (X(e.fromIdx) + X(e.idx)) / 2, y, C.htf, e.dir === 1, FONT)
    }
  }

  for (const e of r.breaks) {
    if (e.internal ? !s.showInternal : !s.showSwing) continue
    if (!inView(e.fromIdx, e.idx)) continue
    const col = e.dir === 1 ? C.up : C.down
    const y = Y(e.level)
    seg(g, X(e.fromIdx), y, X(e.idx), y, e.internal ? `rgba(${rgb(e.dir)}, 0.7)` : col, e.internal ? 1 : 1.5, e.internal ? [3, 3] : [])
    label(g, e.internal ? `i${e.kind}` : e.kind, (X(e.fromIdx) + X(e.idx)) / 2, y, col, e.dir === 1, e.internal ? SMALL : FONT)
  }

  if (s.showLabels) {
    for (const w of r.swings) {
      if (w.idx < i0 || w.idx > i1) continue
      const col = w.label === 'HH' || w.label === 'HL' ? C.up : w.label === 'LH' || w.label === 'LL' ? C.down : C.muted
      label(g, w.label, X(w.idx), Y(w.price) + (w.high ? -10 : 10), col, w.high, FONT)
    }
  }

  if (s.showSweeps) {
    for (const w of r.sweeps) {
      if (!inView(w.fromIdx, w.idx)) continue
      seg(g, X(w.fromIdx), Y(w.level), X(w.idx), Y(w.level), C.sweep, 1, [1, 2])
      const yx = Y(w.extreme)
      const x = X(w.idx)
      g.strokeStyle = C.sweep
      g.lineWidth = 1.5
      g.beginPath()
      g.moveTo(x - 3, yx - 3)
      g.lineTo(x + 3, yx + 3)
      g.moveTo(x + 3, yx - 3)
      g.lineTo(x - 3, yx + 3)
      g.stroke()
      const tag = w.source === 'eq' ? (w.dir === 1 ? 'EQL sweep' : 'EQH sweep') : w.source === 'swing' ? 'Sweep' : '$'
      label(g, tag, x, yx + (w.dir === 1 ? 4 : -4), C.sweep, w.dir === -1)
    }
  }

  if (s.showTrades) for (const t of r.trades) if (inView(t.entryIdx, t.exitIdx ?? n - 1)) drawTrade(g, t, X, Y, xEnd(t.exitIdx), barW)

  const tableH = s.table ? drawTable(g, rect, r, n) : 0
  if (s.stats) drawStats(g, rect, r, rect.y + 8 + tableH + 6)
  g.restore()
}

function drawTrade(g: CanvasRenderingContext2D, t: SmcTrade, X: (i: number) => number, Y: (p: number) => number, xe: number, barW: number): void {
  const xa = X(t.entryIdx) - barW / 2
  const w = Math.max(2, xe - xa)
  const ye = Y(t.entry)
  g.fillStyle = C.reward
  g.fillRect(xa, Math.min(ye, Y(t.target)), w, Math.abs(Y(t.target) - ye))
  g.fillStyle = C.risk
  g.fillRect(xa, Math.min(ye, Y(t.stop)), w, Math.abs(Y(t.stop) - ye))
  seg(g, xa, ye, xa + w, ye, C.entry, 1)
  if (t.exitIdx === null) {
    pill(g, xa + w - 2, Y(t.target), `TP ${fmtPrice(t.target)}`, C.up)
    pill(g, xa + w - 2, ye, `${t.dir === 1 ? 'Long' : 'Short'} ${fmtPrice(t.entry)} · ${t.rr.toFixed(1)}R`, C.htf)
    pill(g, xa + w - 2, Y(t.stop), `SL ${fmtPrice(t.stop)}`, C.down)
  } else if (t.r !== null) {
    g.font = SMALL
    g.fillStyle = t.r > 0 ? C.up : C.down
    g.textAlign = 'left'
    g.textBaseline = 'middle'
    g.fillText(`${signed(t.r)}R`, xa + w + 3, Y(t.exitPrice as number))
  }
}

function box(g: CanvasRenderingContext2D, rows: { text: string; color: string }[], x: number, y: number, alignRight: boolean): number {
  g.font = FONT
  const w = Math.max(...rows.map((q) => g.measureText(q.text).width)) + 16
  const h = rows.length * 15 + 8
  const x0 = alignRight ? x - w : x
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

const trendRow = (name: string, v: number): { text: string; color: string } => ({
  text: `${name}: ${v === 1 ? '▲ Bullish' : v === -1 ? '▼ Bearish' : '— none'}`,
  color: v === 1 ? C.up : v === -1 ? C.down : C.muted,
})

function drawTable(g: CanvasRenderingContext2D, rect: Rect, r: SmcResult, n: number): number {
  const i = n - 1
  const rows = r.htf.map((h) => trendRow(tfName(h.tfMin), h.bias[i]))
  rows.push(trendRow('Swing', r.trend[i]), trendRow('Internal', r.internalTrend[i]))
  const b1 = r.htf[0]?.bias[i] ?? 0
  const b2 = r.htf[1]?.bias[i] ?? b1
  const htfAgree = b1 !== 0 && b1 === b2
  const aligned = htfAgree && r.internalTrend[i] === b1
  rows.push({
    text: r.weekend[i] ? 'Weekend — no setups' : aligned ? `Top-down: ALIGNED ${b1 === 1 ? 'LONG' : 'SHORT'}` : htfAgree ? `HTFs ${b1 === 1 ? 'bullish' : 'bearish'} — wait for LTF shift` : 'HTFs disagree — stand aside',
    color: r.weekend[i] ? C.muted : aligned ? (b1 === 1 ? C.up : C.down) : C.sweep,
  })
  return box(g, rows, rect.x + rect.width - 70, rect.y + 8, true)
}

function drawStats(g: CanvasRenderingContext2D, rect: Rect, r: SmcResult, y: number): void {
  const done = r.trades.filter((t) => t.r !== null)
  const wins = done.filter((t) => (t.r as number) > 0).length
  const net = done.reduce((a, t) => a + (t.r as number), 0)
  const gw = done.filter((t) => (t.r as number) > 0).reduce((a, t) => a + (t.r as number), 0)
  const gl = -done.filter((t) => (t.r as number) < 0).reduce((a, t) => a + (t.r as number), 0)
  const rows = [
    {
      text: done.length ? `Setups ${done.length} · win ${Math.round((100 * wins) / done.length)}% · ${signed(net)}R · PF ${gl > 0 ? (gw / gl).toFixed(2) : '—'}` : 'Setups: none on this history',
      color: C.text,
    },
    { text: 'Before fees (≈ 4 bps round trip on gold)', color: C.muted },
    { text: 'Tested best on 15m: 4H + 1H agree, market, 3R', color: C.muted },
  ]
  box(g, rows, rect.x + rect.width - 70, y, true)
}
