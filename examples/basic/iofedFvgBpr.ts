// "IOFED + FVG + BPR" — Indicators-menu entry ported from 122.txt (Pine v5).
// Math: src/overlays/iofedFvgBprModel.ts. Drawn through the canvas-indicator hook
// (see CanvasSource in custom-indicators.ts): fair-value-gap boxes (bullish / bearish colour),
// BPR overlaps (orange, dashed), and BUY / SELL labels on IOFED entries, as in the Pine script.
//
// Added to the port (optional, Pine behaviour by default): a dashed stop line from each signal
// (gap bottom for buys, gap top for sells) and a faint display of mitigated / expired zones.

import type { Candle, IndicatorDef, IndicatorParam } from '../../src/index'
import type { Converters } from '../../src/drawings/types'
import { IOFED_FVG_DEFAULTS, computeIofedFvg, type FvgZone, type IofedFvgResult } from '../../src/overlays/iofedFvgBprModel'
import { COL, colorOpts, PALETTE } from './flyingCpr'
import type { CanvasIndicatorContext } from './shankyCombo'

type Rect = { x: number; y: number; width: number; height: number }

const D = IOFED_FVG_DEFAULTS
const toggle = (key: string, label: string, def: boolean, group: string): IndicatorParam => ({ key, label, default: def ? 1 : 0, toggle: true, group })
const num = (key: string, label: string, def: number, group: string, min?: number, max?: number, step?: number): IndicatorParam => ({ key, label, default: def, min, max, step, group })
const pick = (key: string, label: string, def: number, group: string, options: { value: number; label: string }[]): IndicatorParam => ({ key, label, default: def, group, options })

const G_FVG = 'Fair Value Gaps'
const G_BPR = 'Balanced Price Range'
const G_SIG = 'IOFED entry'
const G_BIAS = 'Directional bias'
const G_ST = 'Style'

export const iofedFvgBpr: IndicatorDef = {
  id: 'iofed_fvg_bpr',
  label: 'IOFED + FVG + BPR Signals',
  shortLabel: 'IOFED FVG BPR',
  placement: 'overlay',
  params: [
    num('minGapAtr', 'Min gap size (x ATR14)', D.minGapAtr, G_FVG, 0, 5, 0.05),
    toggle('requireDisp', 'Require displacement candle in middle', D.requireDisp, G_FVG),
    num('maxFvgs', 'Max tracked FVGs', D.maxFvgs, G_FVG, 5, 150, 1),
    num('maxAge', 'FVG expires after N bars', D.maxAge, G_FVG, 5, 5000, 1),
    toggle('showMitigated', 'Keep mitigated / expired zones on chart (faint)', false, G_FVG),
    num('bprLookback', 'BPR lookback (bars)', D.bprLookback, G_BPR, 2, 500, 1),
    toggle('reqBpr', 'Only signal when FVG + BPR confluence', D.reqBpr, G_BPR),
    toggle('reqPartial', 'Partial retracement only (wick stays inside gap)', D.reqPartial, G_SIG),
    toggle('reqReject', 'Require rejection candle', D.reqReject, G_SIG),
    toggle('useBias', 'Use EMA bias filter', D.useBias, G_BIAS),
    num('biasLen', 'Bias EMA length (chart timeframe)', D.biasLen, G_BIAS, 2, 1000, 1),
    toggle('stopLines', 'Draw stop line from each signal', true, G_ST),
    pick('bullColor', 'Bullish FVG colour', COL.Teal, G_ST, colorOpts),
    pick('bearColor', 'Bearish FVG colour', COL.Red, G_ST, colorOpts),
    num('zoneAlpha', 'Zone fill opacity %', 20, G_ST, 5, 100, 5),
  ],
  compute: () => [],
}

interface Display {
  showMitigated: boolean
  stopLines: boolean
  bull: string
  bear: string
  zoneAlpha: number
}

export interface IofedFvgBprModel {
  display: Display
  result: IofedFvgResult
}

const BPR_HEX = '#ff9800'
const DEAD_HEX = '#9e9e9e'

const rgba = (hex: string, a: number): string => {
  const v = parseInt(hex.slice(1), 16)
  return `rgba(${(v >> 16) & 255}, ${(v >> 8) & 255}, ${v & 255}, ${a})`
}

export function computeIofedFvgBprModel(candles: Candle[], p: Record<string, number>, _ctx: CanvasIndicatorContext): IofedFvgBprModel {
  const b = (k: string, d: boolean): boolean => (p[k] === undefined ? d : p[k] !== 0)
  const n = (k: string, d: number): number => (Number.isFinite(p[k]) ? p[k] : d)
  const col = (k: string, d: number): string => (PALETTE[Math.round(n(k, d))] ?? PALETTE[d])[1]
  const result = computeIofedFvg(candles, {
    minGapAtr: n('minGapAtr', D.minGapAtr),
    requireDisp: b('requireDisp', D.requireDisp),
    maxFvgs: Math.max(5, Math.round(n('maxFvgs', D.maxFvgs))),
    maxAge: Math.max(5, Math.round(n('maxAge', D.maxAge))),
    bprLookback: Math.max(2, Math.round(n('bprLookback', D.bprLookback))),
    reqBpr: b('reqBpr', D.reqBpr),
    reqPartial: b('reqPartial', D.reqPartial),
    reqReject: b('reqReject', D.reqReject),
    useBias: b('useBias', D.useBias),
    biasLen: Math.max(2, Math.round(n('biasLen', D.biasLen))),
  })
  return {
    result,
    display: {
      showMitigated: b('showMitigated', false),
      stopLines: b('stopLines', true),
      bull: col('bullColor', COL.Teal),
      bear: col('bearColor', COL.Red),
      zoneAlpha: Math.min(1, Math.max(0.05, n('zoneAlpha', 20) / 100)),
    },
  }
}

export function drawIofedFvgBpr(g: CanvasRenderingContext2D, conv: Converters, rect: Rect, candles: Candle[], model: IofedFvgBprModel, _ctx: CanvasIndicatorContext): void {
  const n = candles.length
  if (n < 3) return
  const { display: s, result: r } = model
  const right = rect.x + rect.width
  const last = n - 1
  const X = (i: number): number => conv.timeToX(candles[Math.max(0, Math.min(i, last))].time)
  const priceY = (v: number): number => Math.round(conv.priceToY(v)) + 0.5
  const inView = (y: number): boolean => y >= rect.y && y <= rect.y + rect.height

  // a zone is drawn only while the Pine script would still hold its box
  const visible = (z: FvgZone): boolean => {
    if (z.overflow) return false
    if (z.deadAt === null) return true
    return s.showMitigated
  }

  g.save()
  g.beginPath()
  g.rect(rect.x, rect.y, rect.width, rect.height)
  g.clip()

  // FVG and BPR boxes: start two bars before the gap's 3rd candle (as in Pine), end at the death bar or the last bar
  const boxes = (z: FvgZone): void => {
    const x1 = X(z.born - 2)
    const x2 = X(z.deadAt ?? last)
    if (x2 < rect.x || x1 > right) return
    const dead = z.deadAt !== null
    const base = z.dir === 1 ? s.bull : s.bear
    const yTop = priceY(z.top)
    const yBot = priceY(z.bottom)
    g.fillStyle = rgba(dead ? DEAD_HEX : base, dead ? s.zoneAlpha * 0.4 : s.zoneAlpha)
    g.fillRect(x1, Math.min(yTop, yBot), x2 - x1, Math.abs(yBot - yTop))
    if (z.hasBpr && z.bprTop !== null && z.bprBottom !== null) {
      const yb1 = priceY(z.bprTop)
      const yb2 = priceY(z.bprBottom)
      g.fillStyle = rgba(BPR_HEX, dead ? 0.1 : 0.3)
      g.strokeStyle = rgba(BPR_HEX, dead ? 0.4 : 1)
      g.lineWidth = 1
      g.setLineDash([4, 3])
      g.fillRect(x1, Math.min(yb1, yb2), x2 - x1, Math.abs(yb2 - yb1))
      g.strokeRect(x1, Math.min(yb1, yb2), x2 - x1, Math.abs(yb2 - yb1))
      g.setLineDash([])
    }
  }
  for (const z of r.zones) if (visible(z)) boxes(z)

  // stop lines from each signal, to the right edge
  if (s.stopLines) {
    for (const sig of r.signals) {
      const x1 = X(sig.index)
      if (x1 > right) continue
      const y = priceY(sig.stop)
      if (!inView(y)) continue
      g.strokeStyle = rgba(sig.side === 1 ? s.bull : s.bear, 0.9)
      g.lineWidth = 1
      g.setLineDash([3, 3])
      g.beginPath()
      g.moveTo(x1, y)
      g.lineTo(right, y)
      g.stroke()
    }
    g.setLineDash([])
  }

  // BUY / SELL labels on signal bars: buy below the bar, sell above, like Pine's belowbar / abovebar labels
  g.font = "600 10px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"
  g.textBaseline = 'middle'
  g.textAlign = 'center'
  for (const sig of r.signals) {
    const x = X(sig.index)
    if (x < rect.x || x > right) continue
    const text = (sig.side === 1 ? 'BUY' : 'SELL') + (sig.bpr ? ' +BPR' : '')
    const w = g.measureText(text).width + 10
    const h = 14
    const bar = candles[sig.index]
    const yBar = sig.side === 1 ? priceY(bar.low) + 14 : priceY(bar.high) - 14
    if (!inView(yBar)) continue
    g.fillStyle = sig.side === 1 ? rgba(s.bull, 0.95) : rgba(s.bear, 0.95)
    g.beginPath()
    g.roundRect(x - w / 2, yBar - h / 2, w, h, 3)
    g.fill()
    g.fillStyle = '#fff'
    g.fillText(text, x, yBar + 0.5)
  }

  g.restore()
}
