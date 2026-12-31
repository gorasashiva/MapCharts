// Three indicators from "3 indicators" (JK.txt, Shanky's Fire edition.txt, shanky's deadline.txt).
// Math: src/overlays/jkFireDeadlineModel.ts. Lines and histograms are plain IndicatorOutputs; the
// Buy/Sell labels are Signals (so the Strategy Tester can backtest them); candle colours and the
// DeadLine price panel draw on the canvas overlay.
//
// Bar replay: every model looks only backward, and a signal waits for its candle to close (a replayed
// bar is always closed), so the chart at a replay cursor matches what the live chart showed then.

import type { Candle, IndicatorDef, IndicatorOutput, IndicatorParam } from '../../src/index'
import type { Converters } from '../../src/drawings/types'
import {
  ALIVE_DEAD_DEFAULTS,
  DEADLINE_DEFAULTS,
  FIRE_DEFAULTS,
  SOURCE_OPTIONS,
  TIMEFRAME_OPTIONS,
  aliveDeadOnChart,
  deadLineOnChart,
  fireOnChart,
  lastBarOpen,
  type AliveDeadOptions,
  type AliveDeadResult,
  type DeadLineOptions,
  type DeadLineResult,
  type FireOptions,
} from '../../src/overlays/jkFireDeadlineModel'
import type { CanvasIndicatorContext } from './shankyCombo'
import { candleSig, fmtPrice, makeMemo, visibleRange, type Rect } from './canvasPlot'
import type { Signal } from './custom-indicators'

const num = (key: string, label: string, def: number, group: string, min: number, max: number, step = 1): IndicatorParam => ({ key, label, default: def, min, max, step, group })
const toggle = (key: string, label: string, def: boolean, group: string): IndicatorParam => ({ key, label, default: def ? 1 : 0, toggle: true, group })
const source = (def: number, group: string): IndicatorParam => ({ key: 'source', label: 'Source', default: def, options: SOURCE_OPTIONS, group })
const ri = (p: Record<string, number>, k: string, d: number): number => Math.max(1, Math.round(Number.isFinite(p[k]) ? p[k] : d))
const rf = (p: Record<string, number>, k: string, d: number): number => (Number.isFinite(p[k]) ? p[k] : d)
const on = (p: Record<string, number>, k: string, d: boolean): boolean => (p[k] === undefined ? d : p[k] !== 0)

/** Pine's Calculation section: run the study on another timeframe (above the chart's, a whole multiple of it). */
const CALC: IndicatorParam[] = [
  { key: 'tf', label: 'Timeframe', default: 0, options: TIMEFRAME_OPTIONS, group: 'Calculation' },
  { key: 'waitClose', label: 'Wait for timeframe closes', default: 1, toggle: true, group: 'Calculation' },
]
const tfOf = (p: Record<string, number>): number => Math.max(0, Math.round(rf(p, 'tf', 0)))

const CANDLE_TYPES = new Set(['candles', 'hollow', 'volcandles'])
const GREEN = '#4CAF50'
const RED = '#FF5252'

// ---------------------------------------------------------------------------
// Alive / Dead MACD (JK.txt)
// ---------------------------------------------------------------------------

const AD = ALIVE_DEAD_DEFAULTS
export const aliveDeadMacd: IndicatorDef = {
  id: 'alive_dead_macd',
  label: 'Alive / Dead MACD',
  shortLabel: 'Alive/Dead MACD',
  placement: 'overlay',
  params: [
    num('fast', 'MACD fast', AD.fast, 'Signals', 1, 200),
    num('slow', 'MACD slow', AD.slow, 'Signals', 2, 400),
    num('sigLen', 'MACD signal', AD.sigLen, 'Signals', 1, 200),
    toggle('wait', 'Wait for the candle to close', AD.wait, 'Signals'),
    toggle('colorCandles', 'Colour candles', true, 'Candle colours'),
    num('adxLen', 'ADX / DI length', AD.adxLen, 'Candle colours', 1, 200),
    num('adxMin', 'Minimum ADX for a coloured candle', AD.adxMin, 'Candle colours', 0, 100, 0.5),
    toggle('showLevels', 'Show targets and stop', true, 'Targets and stop'),
    num('atrLen', 'ATR length', AD.atrLen, 'Targets and stop', 1, 200),
    num('m1', 'TP1 (x ATR)', AD.m1, 'Targets and stop', 0.1, 50, 0.1),
    num('m2', 'TP2 (x ATR)', AD.m2, 'Targets and stop', 0.1, 50, 0.1),
    num('m3', 'TP3 (x ATR)', AD.m3, 'Targets and stop', 0.1, 50, 0.1),
    num('ms', 'SL (x ATR)', AD.ms, 'Targets and stop', 0.1, 50, 0.1),
    ...CALC,
  ],
  compute(candles, params): IndicatorOutput[] {
    if (!on(params, 'showLevels', true)) return []
    const r = aliveDead(candles, params)
    const side = (s: (number | null)[], d: 1 | -1): (number | null)[] => s.map((v, i) => (r.dir[i] === d ? v : null))
    return [
      { name: 'BUY TP1', values: side(r.tp1, 1), color: GREEN },
      { name: 'BUY TP2', values: side(r.tp2, 1), color: 'rgba(76,175,80,0.7)' },
      { name: 'BUY TP3', values: side(r.tp3, 1), color: 'rgba(76,175,80,0.4)' },
      { name: 'BUY SL', values: side(r.sl, 1), color: RED },
      { name: 'SELL TP1', values: side(r.tp1, -1), color: RED },
      { name: 'SELL TP2', values: side(r.tp2, -1), color: 'rgba(255,82,82,0.7)' },
      { name: 'SELL TP3', values: side(r.tp3, -1), color: 'rgba(255,82,82,0.4)' },
      { name: 'SELL SL', values: side(r.sl, -1), color: GREEN },
    ]
  },
}

function aliveDeadOptions(p: Record<string, number>): AliveDeadOptions {
  return {
    fast: ri(p, 'fast', AD.fast),
    slow: ri(p, 'slow', AD.slow),
    sigLen: ri(p, 'sigLen', AD.sigLen),
    wait: on(p, 'wait', AD.wait),
    adxLen: ri(p, 'adxLen', AD.adxLen),
    adxMin: rf(p, 'adxMin', AD.adxMin),
    atrLen: ri(p, 'atrLen', AD.atrLen),
    m1: rf(p, 'm1', AD.m1),
    m2: rf(p, 'm2', AD.m2),
    m3: rf(p, 'm3', AD.m3),
    ms: rf(p, 'ms', AD.ms),
  }
}

const adMemo = makeMemo<AliveDeadResult>(4)
function aliveDead(candles: Candle[], p: Record<string, number>): AliveDeadResult {
  const open = lastBarOpen(candles)
  return adMemo('ad', `${candleSig(candles, p)}|${open}`, () => aliveDeadOnChart(candles, aliveDeadOptions(p), tfOf(p), on(p, 'waitClose', true)))
}

/** ALIVE / DEAD labels: kind buy / sell, so the Strategy Tester backtests them. */
export function aliveDeadSignals(candles: Candle[], params: Record<string, number>): Signal[] {
  const r = aliveDead(candles, params)
  const out: Signal[] = []
  for (let i = 0; i < candles.length; i++) {
    if (r.alive[i]) out.push({ time: candles[i].time, price: candles[i].low, kind: 'buy', text: 'ALIVE 💀', color: GREEN })
    else if (r.dead[i]) out.push({ time: candles[i].time, price: candles[i].high, kind: 'sell', text: 'DEAD ☠️', color: RED })
  }
  return out
}

export interface AliveDeadModel {
  color: (1 | -1 | 0)[] | null
}

export function computeAliveDeadModel(candles: Candle[], params: Record<string, number>): AliveDeadModel {
  return { color: on(params, 'colorCandles', true) ? aliveDead(candles, params).color : null }
}

/** plotcandle(): repaint each candle green / red / white over the chart's own candle. */
export function drawAliveDead(g: CanvasRenderingContext2D, conv: Converters, rect: Rect, candles: Candle[], model: AliveDeadModel, ctx: CanvasIndicatorContext): void {
  const col = model.color
  if (!col || candles.length < 2 || !CANDLE_TYPES.has(ctx.chartType)) return
  const [from, to] = visibleRange(candles, conv, rect)
  const barW = Math.abs(conv.timeToX(candles[1].time) - conv.timeToX(candles[0].time)) || 6
  const bw = Math.max(1, barW * 0.7)
  for (let i = from; i <= to && i < candles.length; i++) {
    const c = candles[i]
    const x = conv.timeToX(c.time)
    const fill = col[i] === 1 ? GREEN : col[i] === -1 ? RED : '#ffffff'
    g.strokeStyle = '#808080'
    g.lineWidth = 1
    g.beginPath()
    g.moveTo(Math.round(x) + 0.5, conv.priceToY(c.high))
    g.lineTo(Math.round(x) + 0.5, conv.priceToY(c.low))
    g.stroke()
    const yo = conv.priceToY(c.open)
    const yc = conv.priceToY(c.close)
    const top = Math.min(yo, yc)
    const h = Math.max(1, Math.abs(yc - yo))
    g.fillStyle = fill
    g.fillRect(x - bw / 2, top, bw, h)
    if (bw >= 3) {
      g.strokeStyle = '#000000'
      g.strokeRect(x - bw / 2 + 0.5, top + 0.5, Math.max(0, bw - 1), Math.max(0, h - 1))
    }
  }
}

// ---------------------------------------------------------------------------
// Fire (Shanky's Fire edition.txt)
// ---------------------------------------------------------------------------

const FD = FIRE_DEFAULTS
export const fireAo: IndicatorDef = {
  id: 'fire_ao',
  label: 'Fire (AO 8/21)',
  shortLabel: 'Fire',
  placement: 'pane',
  params: [
    source(FD.source, 'Oscillator'),
    num('fastLen', 'Fast EMA', FD.fastLen, 'Oscillator', 1, 200),
    num('slowLen', 'Slow EMA', FD.slowLen, 'Oscillator', 1, 400),
    num('mult', 'Multiplier', FD.mult, 'Oscillator', 0.1, 100, 0.1),
    toggle('signals', 'Zero-cross Buy / Sell on the chart (for the Strategy Tester)', true, 'Signals'),
    ...CALC,
  ],
  compute(candles, params): IndicatorOutput[] {
    const r = fireResult(candles, params)
    return [
      { name: 'Fire rising', values: r.osc.map((v, i) => (r.rising[i] ? v : null)), color: '#9598a1', style: 'histogram' },
      { name: 'Fire falling', values: r.osc.map((v, i) => (r.rising[i] ? null : v)), color: '#fb2b3c', style: 'histogram' },
    ]
  },
}

function fireOptions(p: Record<string, number>): FireOptions {
  return { source: Math.round(rf(p, 'source', FD.source)), fastLen: ri(p, 'fastLen', FD.fastLen), slowLen: ri(p, 'slowLen', FD.slowLen), mult: rf(p, 'mult', FD.mult) }
}

const fireMemo = makeMemo<ReturnType<typeof fireOnChart>>(4)
function fireResult(candles: Candle[], p: Record<string, number>): ReturnType<typeof fireOnChart> {
  const open = lastBarOpen(candles)
  return fireMemo('fire', `${candleSig(candles, p)}|${open}`, () => fireOnChart(candles, fireOptions(p), tfOf(p), on(p, 'waitClose', true)))
}

/** Fire's zero crosses (its alert conditions) as Buy / Sell on closed candles. */
export function fireSignals(candles: Candle[], params: Record<string, number>): Signal[] {
  if (!on(params, 'signals', true)) return []
  const { cross } = fireResult(candles, params)
  const out: Signal[] = []
  for (let i = 0; i < candles.length; i++) {
    if (cross[i] === 1) out.push({ time: candles[i].time, price: candles[i].low, kind: 'buy', text: 'Fire ▲' })
    else if (cross[i] === -1) out.push({ time: candles[i].time, price: candles[i].high, kind: 'sell', text: 'Fire ▼' })
  }
  return out
}

// ---------------------------------------------------------------------------
// DeadLine (shanky's deadline.txt)
// ---------------------------------------------------------------------------

const DL = DEADLINE_DEFAULTS
export const deadLine: IndicatorDef = {
  id: 'deadline_ppo',
  label: 'DeadLine (PPO 5/34/5)',
  shortLabel: 'DeadLine',
  placement: 'overlay',
  params: [
    source(DL.source, 'Signal'),
    num('fastLen', 'Fast EMA', DL.fastLen, 'Signal', 1, 200),
    num('slowLen', 'Slow EMA', DL.slowLen, 'Signal', 1, 400),
    num('sigLen', 'Signal EMA', DL.sigLen, 'Signal', 1, 200),
    toggle('confirmOnly', 'Signal only on candle close', DL.confirmOnly, 'Signal'),
    toggle('showTags', 'Buy / Sell tags', true, 'Display'),
    toggle('showLine', 'Dotted price line', true, 'Display'),
    toggle('showPanel', 'Price panel', true, 'Display'),
    ...CALC,
  ],
  compute(candles, params): IndicatorOutput[] {
    if (!on(params, 'showLine', true)) return []
    const r = deadLineResult(candles, params)
    return [
      { name: 'Buy price line', values: r.entry.map((v, i) => (r.dir[i] === 1 ? v : null)), color: '#00ff00', style: 'dots' },
      { name: 'Sell price line', values: r.entry.map((v, i) => (r.dir[i] === -1 ? v : null)), color: '#ff0000', style: 'dots' },
    ]
  },
}

function deadLineOptions(p: Record<string, number>): DeadLineOptions {
  return {
    source: Math.round(rf(p, 'source', DL.source)),
    fastLen: ri(p, 'fastLen', DL.fastLen),
    slowLen: ri(p, 'slowLen', DL.slowLen),
    sigLen: ri(p, 'sigLen', DL.sigLen),
    confirmOnly: on(p, 'confirmOnly', DL.confirmOnly),
  }
}

const dlMemo = makeMemo<DeadLineResult>(4)
function deadLineResult(candles: Candle[], p: Record<string, number>): DeadLineResult {
  const open = lastBarOpen(candles)
  return dlMemo('dl', `${candleSig(candles, p)}|${open}`, () => deadLineOnChart(candles, deadLineOptions(p), tfOf(p), on(p, 'waitClose', true)))
}

/** Buy / Sell tags. Always produced while the indicator is on, so the Strategy Tester has trades even with the tags hidden. */
export function deadLineSignals(candles: Candle[], params: Record<string, number>): Signal[] {
  const r = deadLineResult(candles, params)
  const show = on(params, 'showTags', true)
  const out: Signal[] = []
  for (let i = 0; i < candles.length; i++) {
    if (r.buy[i]) out.push({ time: candles[i].time, price: candles[i].low, kind: 'buy', text: show ? 'Buy' : '', color: GREEN })
    else if (r.sell[i]) out.push({ time: candles[i].time, price: candles[i].high, kind: 'sell', text: show ? 'Sell' : '', color: RED })
  }
  return show ? out : out.map((s) => ({ ...s, shape: 'dot' as const, color: 'rgba(0,0,0,0)' }))
}

export interface DeadLineModel {
  dir: 1 | -1 | 0
  entry: number | null
  show: boolean
}

export function computeDeadLineModel(candles: Candle[], params: Record<string, number>): DeadLineModel {
  const r = deadLineResult(candles, params)
  const n = candles.length
  return { dir: n ? r.dir[n - 1] : 0, entry: n ? r.entry[n - 1] : null, show: on(params, 'showPanel', true) }
}

/** The price panel: a label right of the last bar with the active side's entry price. */
export function drawDeadLine(g: CanvasRenderingContext2D, conv: Converters, rect: Rect, candles: Candle[], model: DeadLineModel, ctx: CanvasIndicatorContext): void {
  if (!model.show || model.dir === 0 || model.entry === null || candles.length === 0) return
  const last = candles[candles.length - 1]
  const price = fmtPrice(model.entry)
  const lines = ['DeadLine', `Buy Price : ${model.dir === 1 ? price : 'Do Not Trade'}`, `Sell Price : ${model.dir === -1 ? price : 'Do Not Trade'}`]
  g.font = "600 11px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"
  const lh = 16
  const w = Math.max(...lines.map((l) => g.measureText(l).width)) + 16
  const h = lines.length * lh + 8
  ctx.ensureRightGutter?.(w + 24)
  const step = candles.length > 1 ? conv.timeToX(last.time) - conv.timeToX(candles[candles.length - 2].time) : 8
  let x = conv.timeToX(last.time) + Math.max(8, step) + 6
  x = Math.min(x, rect.x + rect.width - w - 4)
  let y = conv.priceToY(last.close) - h / 2
  y = Math.max(rect.y + 4, Math.min(y, rect.y + rect.height - h - 4))
  g.fillStyle = model.dir === 1 ? GREEN : RED
  g.beginPath()
  g.roundRect(x, y, w, h, 4)
  g.fill()
  // pointer to the last close
  g.beginPath()
  g.moveTo(x, y + h / 2 - 6)
  g.lineTo(x - 7, y + h / 2)
  g.lineTo(x, y + h / 2 + 6)
  g.closePath()
  g.fill()
  g.fillStyle = '#ffffff'
  g.textAlign = 'left'
  g.textBaseline = 'middle'
  lines.forEach((l, k) => g.fillText(l, x + 8, y + 4 + lh * k + lh / 2))
}
