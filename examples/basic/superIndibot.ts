// SUPER INDIBOT core port: EMA ribbon, crossover signals, ATR stop/targets,
// and the original signal/trade visuals. Its external-symbol screener and
// fixed-timeframe dashboards are omitted because chart indicators only receive
// the active symbol and timeframe.

import type { Candle, IndicatorDef, IndicatorParam } from '../../src/index'
import type { Converters } from '../../src/drawings/types'
import { INTERVAL_MS, type Interval } from '../../src/core/types'
import { computeSuperIndibot, SUPER_INDIBOT_DEFAULTS, type SuperIndibotOptions, type SuperIndibotResult } from '../../src/overlays/superIndibotModel'
import type { CanvasIndicatorContext } from './shankyCombo'
import { candleSig, makeMemo, visibleRange, type Rect } from './canvasPlot'

const toggle = (key: string, label: string, def: boolean): IndicatorParam => ({ key, label, default: def ? 1 : 0, toggle: true })
const number = (key: string, label: string, def: number, min: number, max: number, step = 1): IndicatorParam => ({ key, label, default: def, min, max, step })

export const superIndibot: IndicatorDef = {
  id: 'super_indibot',
  label: 'SUPER INDIBOT',
  shortLabel: 'SUPER INDIBOT',
  placement: 'overlay',
  params: [
    toggle('showRibbon', 'Show EMA ribbon', true),
    ...SUPER_INDIBOT_DEFAULTS.emaLengths.map((length, i) => number(`ema${i + 1}Length`, `EMA ${i + 1} length`, length, 1, 500)),
    number('extraEmaLength', 'Extra EMA length', SUPER_INDIBOT_DEFAULTS.extraEmaLength, 1, 1000),
    number('takeProfitCount', 'Number of take profits', SUPER_INDIBOT_DEFAULTS.takeProfitCount, 1, 4),
    number('atrMultiplier', 'ATR multiplier for stop', SUPER_INDIBOT_DEFAULTS.atrMultiplier, 0.1, 20, 0.1),
    number('takeProfitFactor', 'TP multiplier (relative to stop)', SUPER_INDIBOT_DEFAULTS.takeProfitFactor, 0.1, 10, 0.1),
    number('atrLength', 'ATR length', SUPER_INDIBOT_DEFAULTS.atrLength, 1, 200),
    toggle('showLevels', 'Show TP / SL lines and boxes', true),
  ],
  compute: () => [],
}

export interface SuperIndibotModel {
  result: SuperIndibotResult
  showRibbon: boolean
  showLevels: boolean
  barMs: number
}

const memo = makeMemo<SuperIndibotResult>()
const RIBBON_COLORS = ['#1573D4', '#3096FF', '#57ABFF', '#85C2FF', '#9BCDFF', '#B3D9FF', '#C9E5FF', '#DFECFB']

export function computeSuperIndibotModel(candles: Candle[], p: Record<string, number>, ctx: CanvasIndicatorContext): SuperIndibotModel {
  const length = (key: string, fallback: number): number => Math.max(1, Math.round(Number.isFinite(p[key]) ? p[key] : fallback))
  const options: SuperIndibotOptions = {
    emaLengths: [
      length('ema1Length', SUPER_INDIBOT_DEFAULTS.emaLengths[0]),
      length('ema2Length', SUPER_INDIBOT_DEFAULTS.emaLengths[1]),
      length('ema3Length', SUPER_INDIBOT_DEFAULTS.emaLengths[2]),
      length('ema4Length', SUPER_INDIBOT_DEFAULTS.emaLengths[3]),
      length('ema5Length', SUPER_INDIBOT_DEFAULTS.emaLengths[4]),
      length('ema6Length', SUPER_INDIBOT_DEFAULTS.emaLengths[5]),
      length('ema7Length', SUPER_INDIBOT_DEFAULTS.emaLengths[6]),
      length('ema8Length', SUPER_INDIBOT_DEFAULTS.emaLengths[7]),
    ],
    extraEmaLength: length('extraEmaLength', SUPER_INDIBOT_DEFAULTS.extraEmaLength),
    atrLength: length('atrLength', SUPER_INDIBOT_DEFAULTS.atrLength),
    atrMultiplier: Math.max(0.1, Number.isFinite(p.atrMultiplier) ? p.atrMultiplier : SUPER_INDIBOT_DEFAULTS.atrMultiplier),
    takeProfitCount: Math.max(1, Math.min(4, Math.round(p.takeProfitCount ?? SUPER_INDIBOT_DEFAULTS.takeProfitCount))),
    takeProfitFactor: Math.max(0.1, Number.isFinite(p.takeProfitFactor) ? p.takeProfitFactor : SUPER_INDIBOT_DEFAULTS.takeProfitFactor),
  }
  const result = memo(`${ctx.symbol}|${ctx.interval}`, candleSig(candles, p), () => computeSuperIndibot(candles, options))
  const interval = ctx.interval as Interval
  return {
    result,
    showRibbon: p.showRibbon !== 0,
    showLevels: p.showLevels !== 0,
    barMs: INTERVAL_MS[interval] ?? (candles.length > 1 ? candles[candles.length - 1].time - candles[candles.length - 2].time : 60_000),
  }
}

const FONT = "600 10px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"

export function drawSuperIndibot(
  g: CanvasRenderingContext2D,
  conv: Converters,
  rect: Rect,
  candles: Candle[],
  model: SuperIndibotModel,
  ctx: CanvasIndicatorContext,
): void {
  if (candles.length < 2) return
  const [from, to] = visibleRange(candles, conv, rect)
  if (to < from) return
  const last = candles.length - 1
  const x = (index: number): number => index < candles.length
    ? conv.timeToX(candles[index].time)
    : conv.timeToX(candles[last].time + (index - last) * model.barMs)
  const y = (price: number): number => conv.priceToY(price)
  const { result } = model

  g.save()
  g.beginPath()
  g.rect(rect.x, rect.y, rect.width, rect.height)
  g.clip()
  g.lineJoin = 'round'

  if (model.showRibbon) {
    for (let series = 0; series < result.emas.length; series++) {
      const values = result.emas[series]
      g.lineWidth = 2
      g.beginPath()
      let open = false
      let previousColor = ''
      for (let i = from; i <= to; i++) {
        const value = values[i]
        if (!Number.isFinite(value)) {
          open = false
          continue
        }
        const color = result.bullish[i] ? RIBBON_COLORS[series] : '#808080'
        if (!open || color !== previousColor) {
          g.strokeStyle = color
          g.beginPath()
          g.moveTo(x(i), y(value))
          open = true
          previousColor = color
          continue
        }
        g.lineTo(x(i), y(value))
        g.stroke()
        g.beginPath()
        g.moveTo(x(i), y(value))
      }
      if (open) g.stroke()
    }
    g.strokeStyle = '#AB47BC'
    g.lineWidth = 2
    g.beginPath()
    let open = false
    for (let i = from; i <= to; i++) {
      if (!Number.isFinite(result.extraEma[i])) {
        open = false
        continue
      }
      if (open) g.lineTo(x(i), y(result.extraEma[i]))
      else {
        g.moveTo(x(i), y(result.extraEma[i]))
        open = true
      }
    }
    g.stroke()
  }

  let gutter = 0
  if (model.showLevels) {
    g.font = FONT
    g.textBaseline = 'middle'
    g.textAlign = 'left'
    for (const trade of result.trades) {
      const tradeEnd = Math.min(trade.endIndex, last)
      if (tradeEnd < from || trade.index > to) continue
      if (!Number.isFinite(trade.stop)) continue
      const live = trade.exitIndex === null && trade === result.trades[result.trades.length - 1]
      const x1 = x(trade.index)
      const x2 = live ? x(last + 10) : x(tradeEnd + 10)
      const endX = Math.min(x2, rect.x + rect.width - 5)
      const color = trade.dir > 0 ? '#00C853' : '#F23645'
      const line = (price: number, lineColor: string, label: string, width: number): void => {
        const py = Math.round(y(price)) + 0.5
        g.strokeStyle = lineColor
        g.fillStyle = lineColor
        g.lineWidth = width
        g.beginPath()
        g.moveTo(x1, py)
        g.lineTo(endX, py)
        g.stroke()
        const text = `${label} ${price.toFixed(2)}`
        const labelX = Math.min(endX + 5, rect.x + rect.width - g.measureText(text).width - 4)
        g.fillText(text, labelX, py)
        if (live) gutter = Math.max(gutter, x2 - x(last) + g.measureText(text).width + 12)
      }
      const entryY = y(trade.entry)
      const stopY = y(trade.stop)
      if (Number.isFinite(entryY) && Number.isFinite(stopY)) {
        g.fillStyle = 'rgba(242, 54, 69, 0.16)'
        g.fillRect(x1, Math.min(entryY, stopY), Math.max(1, endX - x1), Math.max(1, Math.abs(stopY - entryY)))
        line(trade.entry, '#FFF100', 'ENTRY', 2)
        line(trade.stop, '#F23645', 'SL', 2)
      }
      if (trade.targets.length >= 4) {
        const tpY = y(trade.targets[3])
        if (Number.isFinite(tpY)) {
          g.fillStyle = 'rgba(8, 153, 129, 0.16)'
          g.fillRect(x1, Math.min(entryY, tpY), Math.max(1, endX - x1), Math.max(1, Math.abs(tpY - entryY)))
        }
      }
      trade.targets.forEach((target, i) => line(target, color, `TP ${i + 1}`, 1))

    }
  }
  g.font = FONT
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  for (const trade of result.trades) {
    if (trade.index < from || trade.index > to) continue
    const candle = candles[trade.index]
    const label = trade.dir > 0 ? 'BUY' : 'SELL'
    const signalY = y(trade.dir > 0 ? candle.low : candle.high) + (trade.dir > 0 ? 10 : -10)
    g.fillStyle = trade.dir > 0 ? '#4CAF50' : '#F23645'
    g.fillRect(x(trade.index) - 20, signalY - 8, 40, 16)
    g.fillStyle = '#FFFFFF'
    g.fillText(label, x(trade.index), signalY)
  }
  if (gutter > 0) ctx.ensureRightGutter?.(Math.ceil(gutter))
  g.restore()
}
