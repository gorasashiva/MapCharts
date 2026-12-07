// Eagle Scalping System V2 — chart indicator for `2.txt` (the MT4 replica, v4.01 logic). Stored BUY / SELL arrows
// with an alternating, gap-spaced history, latest entry / stop / 1R..5R levels, and a multi-timeframe dashboard.
// The model lives in src/overlays/eagleScalpingV2Model.ts. It sits beside Eagle Scalping V4 (eagleScalping.ts).

import type { Candle, IndicatorDef, IndicatorParam } from '../../src/index'
import type { Converters } from '../../src/drawings/types'
import { computeEagleV2, EAGLE_V2_DEFAULTS, type EagleV2Result } from '../../src/overlays/eagleScalpingV2Model'
import { intervalMsOf } from '../../src/overlays/eagleTf'
import type { CanvasIndicatorContext } from './shankyCombo'
import { candleSig, makeMemo, visibleRange, type Rect } from './canvasPlot'

const toggle = (key: string, label: string, def: boolean): IndicatorParam => ({ key, label, default: def ? 1 : 0, toggle: true })
const number = (key: string, label: string, def: number, min: number, max: number, step = 1): IndicatorParam => ({ key, label, default: def, min, max, step })

const MODE_LABELS = ['Aggressive', 'Scalping', 'Day', 'Swing', 'Lazy'] as const
const LINE_STYLES = ['Solid', 'Dash', 'Dot', 'Dashdot', 'Dashdotdot'] as const
const ARROW_SIZES = [5, 7, 9, 12] as const
const DASH_POS = ['Top Left', 'Top Right', 'Bottom Left', 'Bottom Right'] as const

export const eagleScalpingV2: IndicatorDef = {
  id: 'eagle_scalping_v2',
  label: 'Eagle Scalping System V2',
  shortLabel: 'Eagle V2',
  placement: 'overlay',
  params: [
    { key: 'mode', label: 'Trading mode', default: 0, options: MODE_LABELS.map((label, value) => ({ value, label })) },
    toggle('useHtf', 'Use dual higher-timeframe confirmation', EAGLE_V2_DEFAULTS.useHtf),
    {
      key: 'history',
      label: 'History calculation',
      default: 0,
      options: [
        { value: 0, label: 'On load (centred swings)' },
        { value: 1, label: 'Live, bar-by-bar' },
      ],
    },
    toggle('showSignals', 'Show buy / sell arrows', true),
    toggle('showLevels', 'Show TP / SL levels', true),
    {
      key: 'lineStyle',
      label: 'Lines style',
      default: 0,
      options: LINE_STYLES.map((label, value) => ({ value, label })),
    },
    number('levelDistance', 'Level distance (bars right of last bar)', 40, 1, 450),
    number('riskLength', 'ATR risk length', EAGLE_V2_DEFAULTS.riskLength, 1, 200),
    number('riskMultiplier', 'ATR risk multiplier', EAGLE_V2_DEFAULTS.riskMultiplier, 0.1, 20, 0.1),
    {
      key: 'arrowSize',
      label: 'Arrow size',
      default: 2,
      options: ['Small', 'Normal', 'Large', 'Huge'].map((label, value) => ({ value, label })),
    },
    toggle('zeroOffset', 'Arrows exactly on high / low', EAGLE_V2_DEFAULTS.zeroOffset),
    toggle('showDashboard', 'Show dashboard', true),
    {
      key: 'dashPos',
      label: 'Dashboard position',
      default: 0,
      options: DASH_POS.map((label, value) => ({ value, label })),
    },
  ],
  compute: () => [],
}

export interface EagleScalpingV2Model {
  result: EagleV2Result
  symbol: string
  showSignals: boolean
  showLevels: boolean
  showDashboard: boolean
  lineStyle: number
  levelDistance: number
  arrowSize: number
  dashPos: number
}

const memo = makeMemo<EagleV2Result>()

function pick(v: number | undefined, max: number, fallback: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(max, Math.round(v as number))) : fallback
}

export function computeEagleScalpingV2Model(candles: Candle[], p: Record<string, number>, ctx: CanvasIndicatorContext): EagleScalpingV2Model {
  const options = {
    ...EAGLE_V2_DEFAULTS,
    mode: pick(p.mode, 4, 0),
    useHtf: p.useHtf !== 0,
    liveHistory: pick(p.history, 1, 0) === 1,
    riskLength: Math.max(1, Math.round(Number.isFinite(p.riskLength) ? p.riskLength : EAGLE_V2_DEFAULTS.riskLength)),
    riskMultiplier: Math.max(0.1, Number.isFinite(p.riskMultiplier) ? p.riskMultiplier : EAGLE_V2_DEFAULTS.riskMultiplier),
    zeroOffset: p.zeroOffset === 1,
    intervalMs: intervalMsOf(candles, ctx.interval),
  }
  const result = memo(`${ctx.symbol}|${ctx.interval}|v2`, candleSig(candles, p), () => computeEagleV2(candles, options))
  return {
    result,
    symbol: ctx.symbol,
    showSignals: p.showSignals !== 0,
    showLevels: p.showLevels !== 0,
    showDashboard: p.showDashboard !== 0,
    lineStyle: pick(p.lineStyle, LINE_STYLES.length - 1, 0),
    levelDistance: Math.max(1, Math.round(Number.isFinite(p.levelDistance) ? p.levelDistance : 40)),
    arrowSize: pick(p.arrowSize, ARROW_SIZES.length - 1, 2),
    dashPos: pick(p.dashPos, DASH_POS.length - 1, 0),
  }
}

const FONT = "600 10px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"
const BUY = '#00E676'
const SELL = '#FF5252'
const GOLD = '#DAA520'
const TONE_COLOR: Record<EagleV2Result['dashboard']['tone'], string> = {
  bull: '#00E676',
  'medium-bull': '#00BE64',
  bear: '#FF5252',
  'medium-bear': '#E66450',
  wait: '#FFAA00',
}

function dashFor(style: number): number[] {
  switch (LINE_STYLES[style]) {
    case 'Dash':
      return [6, 4]
    case 'Dot':
      return [2, 3]
    case 'Dashdot':
      return [6, 3, 2, 3]
    case 'Dashdotdot':
      return [6, 3, 2, 3, 2, 3]
    default:
      return []
  }
}

/** Arrow with its tip on the price: up for a buy (base below the tip), down for a sell (base above it). */
function drawArrow(g: CanvasRenderingContext2D, x: number, y: number, dir: 1 | -1, size: number): void {
  g.beginPath()
  g.moveTo(x, y)
  g.lineTo(x - size, y + dir * 1.3 * size)
  g.lineTo(x + size, y + dir * 1.3 * size)
  g.closePath()
  g.fillStyle = dir > 0 ? BUY : SELL
  g.fill()
}

function drawDashboard(g: CanvasRenderingContext2D, rect: Rect, model: EagleScalpingV2Model): void {
  const { dashboard, modeName } = model.result
  const w = 190
  const rowH = 14
  const h = 8 + 16 + 14 + 16 + rowH * dashboard.rows.length + 6 + 18 + 16 + 8
  const right = model.dashPos === 1 || model.dashPos === 3
  const bottom = model.dashPos === 2 || model.dashPos === 3
  const x = right ? rect.x + rect.width - w - 8 : rect.x + 8
  const y = bottom ? rect.y + rect.height - h - 8 : rect.y + 8
  g.fillStyle = 'rgba(12, 14, 18, 0.88)'
  g.fillRect(x, y, w, h)
  g.strokeStyle = 'rgba(218, 165, 32, 0.45)'
  g.lineWidth = 1
  g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1)

  let cy = y + 8
  g.textAlign = 'left'
  g.textBaseline = 'top'
  g.font = "700 12px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"
  g.fillStyle = GOLD
  g.fillText('EAGLE v4.01 (V2)', x + 8, cy)
  cy += 16
  g.font = FONT
  g.fillStyle = '#A0AAB9'
  g.fillText(modeName, x + 8, cy)
  cy += 14
  g.fillStyle = '#C8D2E1'
  g.fillText(model.symbol, x + 8, cy)
  cy += 16
  g.fillStyle = '#788291'
  g.fillText('TF', x + 8, cy)
  g.fillText('SIGNAL', x + 60, cy)
  g.fillText('TREND', x + 130, cy)
  cy += rowH
  for (const row of dashboard.rows) {
    const color = !row.available || row.value === 0 ? '#505A69' : row.value === 1 ? BUY : SELL
    g.fillStyle = '#C8D2E1'
    g.fillText(row.name, x + 8, cy)
    g.fillStyle = color
    g.fillText(!row.available ? 'N/A' : row.value === 1 ? 'BUY' : row.value === -1 ? 'SELL' : '---', x + 60, cy)
    g.fillText(!row.available ? '—' : row.value === 1 ? '▲' : row.value === -1 ? '▼' : '■', x + 130, cy)
    cy += rowH
  }
  cy += 6
  g.font = "700 11px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"
  g.fillStyle = TONE_COLOR[dashboard.tone]
  g.fillText(`${dashboard.icon}  ${dashboard.verdict}`, x + 8, cy)
  cy += 18
  g.font = FONT
  g.fillStyle = '#A0AAB9'
  g.fillText(`Buy confluence: ${dashboard.buys}   |   Sell: ${dashboard.sells}`, x + 8, cy)
}

export function drawEagleScalpingV2(
  g: CanvasRenderingContext2D,
  conv: Converters,
  rect: Rect,
  candles: Candle[],
  model: EagleScalpingV2Model,
): void {
  if (candles.length < 2) return
  const [from, to] = visibleRange(candles, conv, rect)
  if (to < from) return
  const { arrows, levels } = model.result
  const last = candles.length - 1
  g.save()
  g.beginPath()
  g.rect(rect.x, rect.y, rect.width, rect.height)
  g.clip()
  g.font = FONT
  g.textAlign = 'left'
  g.textBaseline = 'middle'

  if (model.showLevels && levels) {
    const xLast = conv.timeToX(candles[last].time)
    const barPx = xLast - conv.timeToX(candles[last - 1].time)
    const x1 = conv.timeToX(candles[levels.index].time)
    const x2 = xLast + barPx * model.levelDistance
    const rows = [
      { value: levels.entry, color: '#FFFFFF', label: `${levels.dir > 0 ? 'BUY' : 'SELL'} ENTRY` },
      { value: levels.stop, color: SELL, label: 'STOP LOSS' },
      ...levels.targets.map((value, i) => ({ value, color: `rgba(0, 230, 118, ${0.9 - i * 0.12})`, label: `TP ${i + 1} (1:${i + 1})` })),
    ]
    g.setLineDash(dashFor(model.lineStyle))
    for (const row of rows) {
      const y = Math.round(conv.priceToY(row.value)) + 0.5
      g.strokeStyle = row.color
      g.lineWidth = row.label === 'STOP LOSS' ? 2 : 1
      g.beginPath()
      g.moveTo(x1, y)
      g.lineTo(x2, y)
      g.stroke()
      g.fillStyle = row.color
      g.fillText(`${row.label} ${row.value.toFixed(2)}`, Math.min(x2 + 5, rect.x + rect.width - 150), y)
    }
    g.setLineDash([])
  }

  if (model.showSignals) {
    const size = ARROW_SIZES[model.arrowSize]
    for (const a of arrows) {
      if (a.index < from || a.index > to) continue
      drawArrow(g, conv.timeToX(candles[a.index].time), conv.priceToY(a.price), a.dir, size)
    }
  }

  g.restore()

  if (model.showDashboard) drawDashboard(g, rect, model)
}
