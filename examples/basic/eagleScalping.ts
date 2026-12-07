// Eagle Scalping System V4 — chart indicator for `1.txt` (Pine v6). Confirmed swing pivots, provisional edge
// signal on the newest bar, higher-timeframe confirmation, and the latest entry / stop / 1R..5R targets.
// The model lives in src/overlays/eagleScalpingV4Model.ts; the Telegram bot keeps its own model (eagleScalpingModel.ts).

import type { Candle, IndicatorDef, IndicatorParam } from '../../src/index'
import type { Converters } from '../../src/drawings/types'
import { computeEagleV4, EAGLE_V4_DEFAULTS, type EagleV4Mode, type EagleV4Result } from '../../src/overlays/eagleScalpingV4Model'
import { intervalMsOf } from '../../src/overlays/eagleTf'
import type { CanvasIndicatorContext } from './shankyCombo'
import { candleSig, makeMemo, visibleRange, type Rect } from './canvasPlot'

const toggle = (key: string, label: string, def: boolean): IndicatorParam => ({ key, label, default: def ? 1 : 0, toggle: true })
const number = (key: string, label: string, def: number, min: number, max: number, step = 1): IndicatorParam => ({ key, label, default: def, min, max, step })

const MODES: EagleV4Mode[] = ['Aggressive', 'Scalping', 'Day', 'Swing', 'Lazy']
const modeOptions = MODES.map((mode, value) => ({ value, label: mode }))
const LINE_STYLES = ['Solid', 'Dash', 'Dot', 'Dashdot', 'Dashdotdot'] as const

export const eagleScalping: IndicatorDef = {
  id: 'eagle_scalping_v4',
  label: 'Eagle Scalping System V4',
  shortLabel: 'Eagle V4',
  placement: 'overlay',
  params: [
    { key: 'mode', label: 'Trading mode', default: 0, options: modeOptions },
    toggle('useHtf', 'Use higher-timeframe confirmation', EAGLE_V4_DEFAULTS.useHtf),
    toggle('showSignals', 'Show buy / sell signals', true),
    toggle('showLevels', 'Show TP / SL levels', true),
    {
      key: 'lineStyle',
      label: 'Lines style',
      default: 0,
      options: LINE_STYLES.map((label, value) => ({ value, label })),
    },
    number('levelDistance', 'Level distance (bars right of last bar)', 40, 1, 450),
    number('atrLength', 'ATR risk length', EAGLE_V4_DEFAULTS.atrLength, 1, 200),
    number('riskMultiplier', 'ATR risk multiplier', EAGLE_V4_DEFAULTS.riskMultiplier, 0.1, 20, 0.1),
  ],
  compute: () => [],
}

export interface EagleScalpingModel {
  result: EagleV4Result
  showSignals: boolean
  showLevels: boolean
  lineStyle: number
  levelDistance: number
}

const memo = makeMemo<EagleV4Result>()

export function computeEagleScalpingModel(candles: Candle[], p: Record<string, number>, ctx: CanvasIndicatorContext): EagleScalpingModel {
  const rawMode = Number.isFinite(p.mode) ? Math.round(p.mode) : 0
  const mode = MODES[Math.max(0, Math.min(MODES.length - 1, rawMode))]
  const options = {
    mode,
    useHtf: p.useHtf !== 0,
    atrLength: Math.max(1, Math.round(Number.isFinite(p.atrLength) ? p.atrLength : EAGLE_V4_DEFAULTS.atrLength)),
    riskMultiplier: Math.max(0.1, Number.isFinite(p.riskMultiplier) ? p.riskMultiplier : EAGLE_V4_DEFAULTS.riskMultiplier),
    intervalMs: intervalMsOf(candles, ctx.interval),
  }
  const result = memo(`${ctx.symbol}|${ctx.interval}|v4`, candleSig(candles, p), () => computeEagleV4(candles, options))
  return {
    result,
    showSignals: p.showSignals !== 0,
    showLevels: p.showLevels !== 0,
    lineStyle: Math.max(0, Math.min(LINE_STYLES.length - 1, Math.round(p.lineStyle ?? 0))),
    levelDistance: Math.max(1, Math.round(Number.isFinite(p.levelDistance) ? p.levelDistance : 40)),
  }
}

const FONT = "600 10px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"
const BUY = '#00C853'
const SELL = '#F23645'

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

export function drawEagleScalping(
  g: CanvasRenderingContext2D,
  conv: Converters,
  rect: Rect,
  candles: Candle[],
  model: EagleScalpingModel,
): void {
  if (candles.length < 2) return
  const [from, to] = visibleRange(candles, conv, rect)
  if (to < from) return
  const { signals, levels } = model.result
  const last = candles.length - 1
  g.save()
  g.beginPath()
  g.rect(rect.x, rect.y, rect.width, rect.height)
  g.clip()
  g.font = FONT
  g.textAlign = 'left'
  g.textBaseline = 'middle'

  // Levels: only the newest signal's levels are shown, as the script keeps one set of seven lines.
  if (model.showLevels && levels) {
    const xLast = conv.timeToX(candles[last].time)
    const barPx = xLast - conv.timeToX(candles[last - 1].time)
    const x1 = conv.timeToX(candles[levels.index].time)
    const x2 = xLast + barPx * model.levelDistance
    const rows = [
      { value: levels.entry, color: '#FFFFFF', label: 'ENTRY' },
      { value: levels.stop, color: SELL, label: 'SL' },
      ...levels.targets.map((value, i) => ({ value, color: `rgba(0, 230, 118, ${0.9 - i * 0.12})`, label: `TP${i + 1}` })),
    ]
    g.setLineDash(dashFor(model.lineStyle))
    for (const row of rows) {
      const y = Math.round(conv.priceToY(row.value)) + 0.5
      g.strokeStyle = row.color
      g.lineWidth = row.label === 'SL' ? 2 : 1
      g.beginPath()
      g.moveTo(x1, y)
      g.lineTo(x2, y)
      g.stroke()
      g.fillStyle = row.color
      g.fillText(`${row.label} ${row.value.toFixed(2)}`, Math.min(x2 + 5, rect.x + rect.width - 90), y)
    }
    g.setLineDash([])
  }

  if (model.showSignals) {
    for (const signal of signals) {
      if (signal.index < from || signal.index > to) continue
      const candle = candles[signal.index]
      const x = conv.timeToX(candle.time)
      const y = conv.priceToY(signal.dir > 0 ? candle.low : candle.high) + (signal.dir > 0 ? 11 : -11)
      g.fillStyle = signal.dir > 0 ? BUY : SELL
      g.fillRect(x - 15, y - 7, 30, 14)
      g.fillStyle = '#FFFFFF'
      g.textAlign = 'center'
      g.fillText(signal.dir > 0 ? 'BUY' : 'SELL', x, y)
      g.textAlign = 'left'
    }
  }
  g.restore()
}
