// Eagle Scalping V4 port: confirmed local pivots, entry/stop/target levels, and buy/sell
// markers. A pivot is only known `pivotSide` bars after it forms, so by default the trade starts on the bar that
// confirmed it (tradeable); 'Pivot close (original Pine)' draws it back on the pivot like the original script. Pine's optional multi-timeframe confirmation
// is omitted because the chart indicator API supplies only the active timeframe.

import type { Candle, IndicatorDef, IndicatorParam } from '../../src/index'
import type { Converters } from '../../src/drawings/types'
import { EAGLE_DEFAULTS, computeEagleScalping, type EagleMode, type EagleScalpingResult } from '../../src/overlays/eagleScalpingModel'
import type { CanvasIndicatorContext } from './shankyCombo'
import { candleSig, makeMemo, visibleRange, type Rect } from './canvasPlot'

const toggle = (key: string, label: string, def: boolean): IndicatorParam => ({ key, label, default: def ? 1 : 0, toggle: true })
const number = (key: string, label: string, def: number, min: number, max: number, step = 1): IndicatorParam => ({ key, label, default: def, min, max, step })

const MODES: EagleMode[] = ['Aggressive', 'Scalping', 'Day', 'Swing', 'Lazy']
const modeOptions = MODES.map((mode, value) => ({ value, label: mode }))

export const eagleScalping: IndicatorDef = {
  id: 'eagle_scalping_v4',
  label: 'Eagle Scalping System V4',
  shortLabel: 'Eagle Scalping',
  placement: 'overlay',
  params: [
    { key: 'mode', label: 'Trading mode', default: 0, options: modeOptions },
    {
      key: 'entry',
      label: 'Entry',
      default: 0,
      options: [
        { value: 0, label: 'At confirmation (tradeable)' },
        { value: 1, label: 'Pivot close (original Pine)' },
      ],
    },
    toggle('showSignals', 'Show buy / sell signals', true),
    toggle('showLevels', 'Show entry, stop and targets', true),
    number('atrLength', 'ATR risk length', EAGLE_DEFAULTS.atrLength, 1, 200),
    number('riskMultiplier', 'ATR risk multiplier', EAGLE_DEFAULTS.riskMultiplier, 0.1, 20, 0.1),
  ],
  compute: () => [],
}

export interface EagleScalpingModel {
  result: EagleScalpingResult
  showSignals: boolean
  showLevels: boolean
}

const memo = makeMemo<EagleScalpingResult>()

export function computeEagleScalpingModel(candles: Candle[], p: Record<string, number>, ctx: CanvasIndicatorContext): EagleScalpingModel {
  const rawMode = Number.isFinite(p.mode) ? Math.round(p.mode) : 0
  const mode = MODES[Math.max(0, Math.min(MODES.length - 1, rawMode))]
  const params = {
    mode,
    // 0 (default) = start the trade on the bar that confirmed the pivot; 1 = the original Pine entry at the pivot's own close
    entry: Math.round(p.entry) === 1 ? ('pivot' as const) : ('confirmation' as const),
    atrLength: Math.max(1, Math.round(Number.isFinite(p.atrLength) ? p.atrLength : EAGLE_DEFAULTS.atrLength)),
    riskMultiplier: Math.max(0.1, Number.isFinite(p.riskMultiplier) ? p.riskMultiplier : EAGLE_DEFAULTS.riskMultiplier),
  }
  const result = memo(`${ctx.symbol}|${ctx.interval}`, candleSig(candles, p), () => computeEagleScalping(candles, params))
  return { result, showSignals: p.showSignals !== 0, showLevels: p.showLevels !== 0 }
}

const FONT = "600 10px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"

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
  const { signals } = model.result
  g.save()
  g.beginPath()
  g.rect(rect.x, rect.y, rect.width, rect.height)
  g.clip()
  g.font = FONT
  g.textAlign = 'left'
  g.textBaseline = 'middle'

  if (model.showLevels) {
    for (const signal of signals) {
      if (signal.endIndex < from || signal.entryIndex > to) continue
      const x1 = conv.timeToX(candles[signal.entryIndex].time)
      const x2 = conv.timeToX(candles[Math.min(signal.endIndex, candles.length - 1)].time)
      const levels = [
        { value: signal.entry, color: '#FFFFFF', label: 'ENTRY' },
        { value: signal.stop, color: '#F23645', label: 'SL' },
        ...signal.targets.map((value, i) => ({ value, color: `rgba(0, 230, 118, ${0.9 - i * 0.12})`, label: `TP${i + 1}` })),
      ]
      for (const level of levels) {
        const y = Math.round(conv.priceToY(level.value)) + 0.5
        g.strokeStyle = level.color
        g.lineWidth = level.label === 'SL' ? 2 : 1
        g.beginPath()
        g.moveTo(x1, y)
        g.lineTo(x2, y)
        g.stroke()
        if (signal.endIndex >= to) {
          g.fillStyle = level.color
          g.fillText(`${level.label} ${level.value.toFixed(2)}`, Math.min(x2 + 5, rect.x + rect.width - 90), y)
        }
      }
    }
  }

  if (model.showSignals) {
    for (const signal of signals) {
      if (signal.entryIndex < from || signal.entryIndex > to) continue
      // the label sits on the bar the trade starts on; in 'confirmation' mode a dot marks the swing pivot itself
      if (signal.entryIndex !== signal.index && signal.index >= from) {
        const pv = candles[signal.index]
        g.fillStyle = signal.dir > 0 ? '#00C853' : '#F23645'
        g.beginPath()
        g.arc(conv.timeToX(pv.time), conv.priceToY(signal.dir > 0 ? pv.low : pv.high), 3, 0, Math.PI * 2)
        g.fill()
      }
      const candle = candles[signal.entryIndex]
      const x = conv.timeToX(candle.time)
      const y = conv.priceToY(signal.dir > 0 ? candle.low : candle.high) + (signal.dir > 0 ? 11 : -11)
      const text = signal.dir > 0 ? 'BUY' : 'SELL'
      g.fillStyle = signal.dir > 0 ? '#00C853' : '#F23645'
      g.fillRect(x - 15, y - 7, 30, 14)
      g.fillStyle = '#FFFFFF'
      g.textAlign = 'center'
      g.fillText(text, x, y)
    }
  }
  g.restore()
}
