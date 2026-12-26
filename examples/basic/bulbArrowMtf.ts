// "Bulb and arrow MTF" — Indicators-menu entry ported from `bulb udpated.pine`.
//   Indicator 1: RSI(14) × SMA(14) cross arrows on the chart timeframe (with optional alerts).
//   Indicator 2: Oikio bulbs and Reversal Zones for four top-down timeframes (4H / 3H / 2H / 1H, editable),
//   each analysed on its own candles fetched from the data feed (request.security), drawn on any chart
//   timeframe equal or lower, with level lines until broken, TF + price tags, RZ legs and a top-down table.
// Timeframes the feed has no candle for (3H) are built from the feed's 1H candles. The forming HTF candle is
// kept current from the chart's live candles. Math: src/overlays/bulbArrowMtfModel.ts.

import type { Candle, IndicatorDef, IndicatorParam } from '../../src/index'
import type { Converters } from '../../src/drawings/types'
import { INTERVAL_MS, type Interval } from '../../src/core/types'
import { computeBulbArrow } from '../../src/overlays/bulbArrowModel'
import { MTF_DEFAULTS, aggregateMtf, computeBulbArrowMtf, mergeLive, htfUpTo, type MtfBar, type MtfLevel, type MtfResult, type MtfRow, type MtfSlot } from '../../src/overlays/bulbArrowMtfModel'
import type { CanvasIndicatorContext } from './shankyCombo'
import { candleSig, compactScale, cornerXY, fmtPrice, makeMemo, type Rect } from './canvasPlot'
import { askNotificationPermissionOnce, fireSignalAlert } from './signalAlert'

const D = MTF_DEFAULTS
const num = (key: string, label: string, def: number, group: string, min?: number, max?: number, step?: number): IndicatorParam => ({ key, label, default: def, min, max, step, group })
const toggle = (key: string, label: string, def: boolean, group: string): IndicatorParam => ({ key, label, default: def ? 1 : 0, toggle: true, group })
const opts = (key: string, label: string, def: number, group: string, list: [number, string][]): IndicatorParam => ({ key, label, default: def, group, options: list.map(([value, l]) => ({ value, label: l })) })

const G_RSI = 'RSI SMA Cross'
const G_SET = 'Oikio Bulb - Settings'
const TF_LIST: [number, string][] = [
  [15, '15m'],
  [30, '30m'],
  [60, '1H'],
  [120, '2H'],
  [180, '3H'],
  [240, '4H'],
  [360, '6H'],
  [720, '12H'],
  [1440, '1D'],
]
const SLOT_DEFAULTS = [240, 180, 120, 60]
const SLOT_GROUPS = ['Top-down TF 1 (highest)', 'Top-down TF 2', 'Top-down TF 3', 'Top-down TF 4 (lowest)']
const SLOT_WIDTH = [3, 2, 2, 1]

export const bulbArrowMtf: IndicatorDef = {
  id: 'bulb_and_arrow_mtf',
  label: 'Bulb and arrow MTF (4H / 3H / 2H / 1H bulbs + Reversal Zones)',
  shortLabel: 'Bulb&Arrow MTF',
  placement: 'overlay',
  params: [
    toggle('showCross', 'RSI SMA cross arrows', true, G_RSI),
    num('rsiLength', 'RSI Length', 14, G_RSI, 1, 200, 1),
    num('smaLength', 'RSI SMA Length', 14, G_RSI, 1, 200, 1),
    toggle('alertBuy', 'Alert: Buy (RSI crossed above RSI SMA)', false, G_RSI),
    toggle('alertSell', 'Alert: Sell (RSI crossed below RSI SMA)', false, G_RSI),
    toggle('alertSound', 'Alert sound', true, G_RSI),

    num('bulbRsiLen', 'Bulb RSI length', D.bulbRsiLen, G_SET, 2, 100, 1),
    num('rzRsiLen', 'Reversal Zone RSI length', D.rzRsiLen, G_SET, 2, 100, 1),
    num('obLevel', 'Overbought >=', D.obLevel, G_SET, 50, 100, 1),
    num('osLevel', 'Oversold <=', D.osLevel, G_SET, 0, 50, 1),
    toggle('confirmedOnly', 'Confirmed HTF bars only (no repaint)', D.confirmedOnly, G_SET),
    num('maxLevels', 'Historical levels kept (per side, per TF, per type)', D.maxLevels, G_SET, 1, 10, 1),
    opts('brkMode', 'Level is broken by', 0, G_SET, [
      [0, 'Close'],
      [1, 'Wick'],
    ]),
    toggle('showBroken', 'Keep broken level lines (faded)', false, G_SET),
    toggle('showLegs', 'Reversal Zone: draw swing leg to previous opposite extreme', true, G_SET),
    toggle('showTags', 'Tag open levels with TF + price', true, G_SET),
    toggle('showTable', 'Show top-down table', true, G_SET),
    opts('tblPos', 'Table position', 0, G_SET, [
      [0, 'Top right'],
      [1, 'Top left'],
      [2, 'Bottom right'],
      [3, 'Bottom left'],
    ]),

    ...SLOT_GROUPS.flatMap((g, k) => [opts(`tf${k + 1}`, 'Timeframe', SLOT_DEFAULTS[k], g, TF_LIST), toggle(`bulb${k + 1}`, 'Bulb', true, g), toggle(`rz${k + 1}`, 'Reversal Zone', true, g)]),
  ],
  compute: () => [],
}

// ---------------------------------------------------------------------------
// Higher-timeframe candles from the data feed (request.security)
// ---------------------------------------------------------------------------
const NATIVE: Record<number, Interval> = { 15: '15m', 30: '30m', 60: '1h', 120: '2h', 240: '4h', 360: '6h', 720: '12h', 1440: '1d' }
const REFRESH_MS = 10 * 60_000 // re-sync with the feed; live updates come from the chart's candles in between
const RETRY_MS = 30_000

interface HtfEntry {
  bars: MtfBar[] | null
  at: number
  loading: boolean
}
const htfCache = new Map<string, HtfEntry>()
let htfVersion = 0

function htfBars(ctx: CanvasIndicatorContext, tfMin: number): HtfEntry {
  const key = `${ctx.symbol}|${tfMin}`
  let e = htfCache.get(key)
  if (!e) {
    e = { bars: null, at: 0, loading: false }
    htfCache.set(key, e)
  }
  const fetchFn = ctx.fetchCandles
  if (fetchFn && !e.loading && Date.now() - e.at > REFRESH_MS) {
    const entry = e
    entry.loading = true
    const native = NATIVE[tfMin]
    const req = native ? fetchFn(ctx.symbol, native, 1000) : fetchFn(ctx.symbol, '1h', Math.min(5000, Math.ceil(tfMin / 60) * 700)).then((b) => aggregateMtf(b, tfMin))
    req
      .then((bars) => {
        entry.bars = bars.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close }))
        entry.at = Date.now()
        htfVersion++
        ctx.refresh?.()
      })
      .catch(() => {
        entry.at = Date.now() - REFRESH_MS + RETRY_MS // retry soon
      })
      .finally(() => {
        entry.loading = false
      })
  }
  return e
}

const secName = (min: number): string => (min < 60 ? `${min}m` : min < 1440 ? `${min / 60}H` : `${min / 1440}D`)

// ---------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------
interface Display {
  showCross: boolean
  showBroken: boolean
  showLegs: boolean
  showTags: boolean
  showTable: boolean
  tblPos: number
}

export interface BulbArrowMtfModel {
  display: Display
  result: MtfResult
  buys: number[]
  sells: number[]
  chartMs: number
  /** Timeframes still waiting for their candles. */
  loading: string[]
}

const memo = makeMemo<BulbArrowMtfModel>()
const alertSeen = new Map<string, number>()

export function computeBulbArrowMtfModel(candles: Candle[], p: Record<string, number>, ctx: CanvasIndicatorContext): BulbArrowMtfModel {
  const n = (k: string, d: number): number => (Number.isFinite(p[k]) ? p[k] : d)
  const chartMs = INTERVAL_MS[ctx.interval as Interval] ?? 60_000
  // look up (and fetch when needed) each timeframe's own candles; their version is part of the memo key
  const tfs = SLOT_DEFAULTS.map((d, k) => n(`tf${k + 1}`, d))
  const entries = tfs.map((tf) => (tf * 60_000 >= chartMs && ctx.fetchCandles ? htfBars(ctx, tf) : null))
  const key = `${ctx.symbol}|${ctx.interval}`
  const model = memo(key, `${candleSig(candles, p)}|v${htfVersion}|${ctx.replay ? 'r' : 'l'}`, () => build(candles, p, chartMs, tfs, entries, ctx.replay === true))
  runAlerts(candles, model, p, ctx)
  return model
}

function build(candles: Candle[], p: Record<string, number>, chartMs: number, tfs: number[], entries: (HtfEntry | null)[], replay: boolean): BulbArrowMtfModel {
  const n = (k: string, d: number): number => (Number.isFinite(p[k]) ? p[k] : d)
  const b = (k: string, d: boolean): boolean => (p[k] === undefined ? d : p[k] !== 0)
  const loading: string[] = []
  const slots: MtfSlot[] = tfs.map((tf, k) => {
    const tfMs = tf * 60_000
    const ok = tfMs >= chartMs
    let bars: MtfBar[] = []
    if (ok) {
      const e = entries[k]
      if (!e) bars = aggregateMtf(candles, tf) // no feed access here: build from the chart's candles
      else if (e.bars) bars = htfUpTo(e.bars, candles, chartMs, tfMs, replay)
      else loading.push(secName(tf))
    }
    return { name: secName(tf), tfMs, bars, ok, bulb: b(`bulb${k + 1}`, true), rz: b(`rz${k + 1}`, true), width: SLOT_WIDTH[k] }
  })
  const result = computeBulbArrowMtf(candles, chartMs, slots, {
    bulbRsiLen: Math.max(2, Math.round(n('bulbRsiLen', D.bulbRsiLen))),
    rzRsiLen: Math.max(2, Math.round(n('rzRsiLen', D.rzRsiLen))),
    obLevel: n('obLevel', D.obLevel),
    osLevel: n('osLevel', D.osLevel),
    confirmedOnly: b('confirmedOnly', D.confirmedOnly),
    maxLevels: Math.min(10, Math.max(1, Math.round(n('maxLevels', D.maxLevels)))),
    brkClose: Math.round(n('brkMode', 0)) === 0,
  })
  const cross = computeBulbArrow(candles, { rsiLength: Math.max(1, Math.round(n('rsiLength', 14))), smaLength: Math.max(1, Math.round(n('smaLength', 14))), bulbRsiLength: 7, zoneRsiLength: 15, overbought: 65, oversold: 35 })
  return {
    result,
    buys: cross.buys,
    sells: cross.sells,
    chartMs,
    loading,
    display: {
      showCross: b('showCross', true),
      showBroken: b('showBroken', false),
      showLegs: b('showLegs', true),
      showTags: b('showTags', true),
      showTable: b('showTable', true),
      tblPos: Math.round(n('tblPos', 0)),
    },
  }
}

// Pine alertcondition() on the RSI SMA cross: once per closed bar (the first look only primes).
function runAlerts(candles: Candle[], m: BulbArrowMtfModel, p: Record<string, number>, ctx: CanvasIndicatorContext): void {
  if (p.alertBuy !== 1 && p.alertSell !== 1) return
  const i = candles.length - 2 // last closed bar
  if (i < 1) return
  const key = `${ctx.symbol}|${ctx.interval}`
  const t = candles[i].time
  const last = alertSeen.get(key)
  alertSeen.set(key, t)
  if (last === undefined || last >= t) return
  askNotificationPermissionOnce()
  const title = `Bulb and arrow MTF · ${ctx.symbol} ${ctx.interval ?? ''}`
  if (p.alertBuy === 1 && m.buys.includes(i)) fireSignalAlert(title, 'RSI crossed above RSI SMA', p.alertSound !== 0)
  if (p.alertSell === 1 && m.sells.includes(i)) fireSignalAlert(title, 'RSI crossed below RSI SMA', p.alertSound !== 0)
}

// ---------------------------------------------------------------------------
// Drawing (Pine palette)
// ---------------------------------------------------------------------------
const C = {
  green: '#3eff3b',
  red: '#ff3b3b',
  buy: '#4caf50',
  sell: '#f23645',
  gray: '120, 123, 134',
}
const SMALL = "600 11px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"
const alpha = (hex: string, a: number): string => {
  const v = parseInt(hex.slice(1), 16)
  return `rgba(${(v >> 16) & 255}, ${(v >> 8) & 255}, ${v & 255}, ${a})`
}
const gray = (transp: number): string => `rgba(${C.gray}, ${1 - transp / 100})`

function arrow(g: CanvasRenderingContext2D, x: number, y: number, up: boolean, color: string): void {
  const d = up ? 1 : -1
  g.fillStyle = color
  g.beginPath()
  g.moveTo(x, y)
  g.lineTo(x - 5, y + d * 7)
  g.lineTo(x - 2, y + d * 7)
  g.lineTo(x - 2, y + d * 14)
  g.lineTo(x + 2, y + d * 14)
  g.lineTo(x + 2, y + d * 7)
  g.lineTo(x + 5, y + d * 7)
  g.closePath()
  g.fill()
}

/** Pine label.style_label_down (box above the point) / style_label_up (below), size.small. */
function rzLabel(g: CanvasRenderingContext2D, x: number, y: number, text: string, isHigh: boolean, color: string): void {
  g.font = SMALL
  const w = g.measureText(text).width + 10
  const h = 17
  const top = isHigh ? y - 6 - h : y + 6
  g.fillStyle = color
  g.beginPath()
  g.roundRect(x - w / 2, top, w, h, 3)
  g.moveTo(x - 5, isHigh ? top + h : top)
  g.lineTo(x, y)
  g.lineTo(x + 5, isHigh ? top + h : top)
  g.fill()
  g.fillStyle = isHigh ? '#fff' : '#000'
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.fillText(text, x, top + h / 2 + 0.5)
}

export function drawBulbArrowMtf(g: CanvasRenderingContext2D, conv: Converters, rect: Rect, candles: Candle[], model: BulbArrowMtfModel, ctx: CanvasIndicatorContext): void {
  const n = candles.length
  if (n < 2) return
  const { result: r, display: s } = model
  const X = (t: number): number => conv.timeToX(t)
  const Y = (v: number): number => conv.priceToY(v)
  const xEnd = X(candles[n - 1].time + 2 * model.chartMs) // Pine: time + barMs * 2

  g.save()
  g.beginPath()
  g.rect(rect.x, rect.y, rect.width, rect.height)
  g.clip()

  // lower timeframes first so the highest one sits on top
  const levels = [...r.levels].sort((a, b) => b.slot - a.slot)
  for (const lv of levels) drawLevelLines(g, lv, X, Y, xEnd, s)
  for (const lv of levels) drawMark(g, lv, X, Y)
  if (s.showTags) {
    g.font = SMALL
    g.textAlign = 'left'
    g.textBaseline = 'middle'
    // one tag per price: levels of several timeframes often share an extreme (Pine would overlap them)
    const tags = new Map<string, { price: number; isHigh: boolean; names: string[] }>()
    for (const lv of [...levels].reverse()) {
      if (lv.brokenAt !== null) continue
      const k = `${lv.isHigh ? 'H' : 'L'}${fmtPrice(lv.price)}`
      const name = `${lv.tf}${lv.isRZ ? ' RZ' : ''}`
      const e = tags.get(k) ?? { price: lv.price, isHigh: lv.isHigh, names: [] }
      if (!e.names.includes(name)) e.names.push(name)
      tags.set(k, e)
    }
    const text = (e: { price: number; names: string[] }): string => `${e.names.join(' · ')} ${fmtPrice(e.price)}`
    let tagW = 0
    for (const e of tags.values()) tagW = Math.max(tagW, g.measureText(text(e)).width)
    // room right of the last bar for the tags (Pine puts them 2 bars past the last one)
    if (tagW > 0) ctx.ensureRightGutter?.(Math.ceil(xEnd - X(candles[n - 1].time) + tagW + 12))
    for (const e of tags.values()) {
      g.fillStyle = e.isHigh ? C.red : C.green
      g.fillText(text(e), xEnd + 4, Y(e.price))
    }
  }

  // RSI SMA cross arrows (plotshape, size.normal)
  if (s.showCross) {
    const t0 = conv.xToTime(rect.x - 20)
    const t1 = conv.xToTime(rect.x + rect.width + 20)
    for (const i of model.buys) if (candles[i].time >= t0 && candles[i].time <= t1) arrow(g, X(candles[i].time), Y(candles[i].low) + 4, true, C.buy)
    for (const i of model.sells) if (candles[i].time >= t0 && candles[i].time <= t1) arrow(g, X(candles[i].time), Y(candles[i].high) - 4, false, C.sell)
  }
  g.restore()

  if (s.showTable) drawTable(g, rect, r.rows, s.tblPos, model.loading)
}

function drawLevelLines(g: CanvasRenderingContext2D, lv: MtfLevel, X: (t: number) => number, Y: (v: number) => number, xEnd: number, s: Display): void {
  const c = lv.isHigh ? C.red : C.green
  const x1 = X(lv.t)
  const y = Y(lv.price)
  if (lv.isRZ && s.showLegs && lv.legP !== null && lv.legT !== null) {
    g.strokeStyle = alpha(c, 0.7)
    g.lineWidth = 1
    g.setLineDash([])
    g.beginPath()
    g.moveTo(x1, y)
    g.lineTo(X(lv.legT), Y(lv.legP))
    g.stroke()
  }
  if (lv.brokenAt !== null && !s.showBroken) return // Pine deletes the line of a broken level
  g.lineWidth = lv.width
  if (lv.brokenAt !== null) {
    g.strokeStyle = alpha(c, 0.3)
    g.setLineDash([1, 3])
  } else {
    g.strokeStyle = c
    g.setLineDash(lv.isRZ ? [] : [6, 4])
  }
  g.beginPath()
  g.moveTo(x1, y)
  g.lineTo(lv.brokenAt !== null ? X(lv.brokenAt) : xEnd, y)
  g.stroke()
  g.setLineDash([])
}

function drawMark(g: CanvasRenderingContext2D, lv: MtfLevel, X: (t: number) => number, Y: (v: number) => number): void {
  const c = lv.isHigh ? C.red : C.green
  const x = X(lv.t)
  const y = Y(lv.price)
  if (lv.isRZ) {
    rzLabel(g, x, y, `RZ ${lv.tf}`, lv.isHigh, c)
    return
  }
  g.fillStyle = alpha(c, 0.5) // label.style_circle, size.tiny, 50 % transparent
  g.beginPath()
  g.arc(x, y, 5, 0, Math.PI * 2)
  g.fill()
}

const stTxt = (st: number): string => (st === 1 ? 'Top (red)' : st === 2 ? 'Bottom (green)' : '-')
const stCol = (st: number): string => (st === 1 ? alpha(C.red, 0.45) : st === 2 ? alpha(C.green, 0.45) : gray(85))

function drawTable(g: CanvasRenderingContext2D, rect: Rect, rows: MtfRow[], pos: number, loading: string[]): void {
  type Cell = { text: string; bg: string }
  const grid: Cell[][] = [
    [
      { text: 'Top-down', bg: gray(30) },
      { text: 'Bulb', bg: gray(30) },
      { text: 'Reversal Zone', bg: gray(30) },
      { text: 'RSI', bg: gray(30) },
    ],
  ]
  for (const r of rows) {
    const wait = r.ok && loading.includes(r.name)
    const live = r.ok && !wait
    grid.push([
      { text: r.name + (r.ok ? '' : ' n/a') + (wait ? ' …' : ''), bg: gray(60) },
      { text: live && r.bulb ? stTxt(r.bulbState) : '-', bg: live && r.bulb ? stCol(r.bulbState) : gray(90) },
      { text: live && r.rz ? stTxt(r.rzState) : '-', bg: live && r.rz ? stCol(r.rzState) : gray(90) },
      { text: live && Number.isFinite(r.rsi) ? r.rsi.toFixed(1) : '-', bg: gray(80) },
    ])
  }
  g.font = SMALL
  const colW = [0, 1, 2, 3].map((c) => Math.max(...grid.map((row) => g.measureText(row[c].text).width)) + 12)
  const rowH = 20
  const w = colW.reduce((a, b) => a + b, 0) + 3
  const h = grid.length * rowH + grid.length - 1
  // drawn at full size, then scaled down on narrow (phone) charts so it does not cover the candles
  const s = compactScale(rect)
  const [x0, y0] = cornerXY(rect, w * s, h * s, pos)
  g.save()
  g.translate(x0, y0)
  g.scale(s, s)
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  grid.forEach((row, ri) => {
    let x = 0
    const y = ri * (rowH + 1)
    row.forEach((cell, ci) => {
      g.fillStyle = cell.bg
      g.fillRect(x, y, colW[ci], rowH)
      g.fillStyle = '#fff'
      g.fillText(cell.text, x + colW[ci] / 2, y + rowH / 2 + 0.5)
      x += colW[ci] + 1
    })
  })
  g.restore()
}
