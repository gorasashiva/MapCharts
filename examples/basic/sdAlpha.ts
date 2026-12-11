// "S&D Alpha" — Indicators-menu entry ported from S&D.pine (S&D Alpha - Supply Demand BOS [Fixed]).
// Math: src/overlays/sdAlphaModel.ts. Drawn through the canvas-indicator hook (see CanvasSource in
// custom-indicators.ts): supply / demand boxes from swing pivots extended to the right edge with a SUPPLY / DEMAND
// tag, and a BOS line + label where a close broke a zone (the zone is then removed), as in the Pine script.

import type { Candle, IndicatorDef, IndicatorParam } from '../../src/index'
import type { Converters } from '../../src/drawings/types'
import { SD_ALPHA_DEFAULTS, computeSdAlpha, type SdAlphaResult } from '../../src/overlays/sdAlphaModel'
import { PALETTE, colorOpts } from './flyingCpr'
import type { CanvasIndicatorContext } from './shankyCombo'

type Rect = { x: number; y: number; width: number; height: number }

const G_IN = 'Inputs'
const G_ST = 'Style'

const D = SD_ALPHA_DEFAULTS
const num = (key: string, label: string, def: number, group: string, min?: number, max?: number, step?: number): IndicatorParam => ({ key, label, default: def, min, max, step, group })
const toggle = (key: string, label: string, def: boolean, group: string): IndicatorParam => ({ key, label, default: def ? 1 : 0, toggle: true, group })
// -1 = the Pine script's own colour; otherwise a palette entry
const pick = (key: string, label: string, pineName: string): IndicatorParam => ({ key, label, default: -1, group: G_ST, options: [{ value: -1, label: `${pineName} (script default)` }, ...colorOpts] })

// the script's colours: fills at 55% transparency, text and BOS lines solid
const PINE = { supFill: '#f48fb1', demFill: '#4db6ac', supText: '#f06292', demText: '#26a69a', supBos: '#ef5350', demBos: '#089981' }

export const sdAlpha: IndicatorDef = {
  id: 'sd_alpha',
  label: 'S&D Alpha - Supply Demand BOS',
  shortLabel: 'S&D Alpha',
  placement: 'overlay',
  params: [
    num('swingLen', 'Swing Length', D.swingLen, G_IN, 2, 200, 1),
    num('keepN', 'History To Keep', D.keepN, G_IN, 1, 100, 1),
    num('widthMult', 'Zone Width (x ATR)', D.widthMult, G_IN, 0.1, 50, 0.1),
    num('atrLen', 'ATR Length', D.atrLen, G_IN, 1, 500, 1),
    pick('supFill', 'Supply Fill', 'Pink'),
    pick('demFill', 'Demand Fill', 'Teal'),
    pick('supBos', 'Supply BOS Line', 'Red'),
    pick('demBos', 'Demand BOS Line', 'Green'),
    num('fillOpacity', 'Zone fill opacity %', 45, G_ST, 5, 100, 5),
    toggle('zoneLabels', 'SUPPLY / DEMAND tags', true, G_ST),
    toggle('bosLabels', 'BOS labels', true, G_ST),
  ],
  compute: () => [],
}

interface Display {
  supFill: string
  demFill: string
  supText: string
  demText: string
  supBos: string
  demBos: string
  alpha: number
  zoneLabels: boolean
  bosLabels: boolean
}

export interface SdAlphaModel {
  display: Display
  result: SdAlphaResult
}

const rgba = (hex: string, a: number): string => {
  const v = parseInt(hex.slice(1), 16)
  return `rgba(${(v >> 16) & 255}, ${(v >> 8) & 255}, ${v & 255}, ${a})`
}

export function computeSdAlphaModel(candles: Candle[], p: Record<string, number>, _ctx: CanvasIndicatorContext): SdAlphaModel {
  const n = (k: string, d: number): number => (Number.isFinite(p[k]) ? p[k] : d)
  const b = (k: string, d: boolean): boolean => (p[k] === undefined ? d : p[k] !== 0)
  // a palette choice recolours the fill / line and its text; -1 keeps the script's pair
  const col = (k: string, pine: string): string => {
    const i = Math.round(n(k, -1))
    return i >= 0 && PALETTE[i] ? PALETTE[i][1] : pine
  }
  const supFill = col('supFill', PINE.supFill)
  const demFill = col('demFill', PINE.demFill)
  return {
    result: computeSdAlpha(candles, {
      swingLen: Math.max(2, Math.round(n('swingLen', D.swingLen))),
      keepN: Math.max(1, Math.min(100, Math.round(n('keepN', D.keepN)))),
      widthMult: Math.max(0.1, n('widthMult', D.widthMult)),
      atrLen: Math.max(1, Math.round(n('atrLen', D.atrLen))),
    }),
    display: {
      supFill,
      demFill,
      supText: n('supFill', -1) >= 0 ? supFill : PINE.supText,
      demText: n('demFill', -1) >= 0 ? demFill : PINE.demText,
      supBos: col('supBos', PINE.supBos),
      demBos: col('demBos', PINE.demBos),
      alpha: Math.min(1, Math.max(0.05, n('fillOpacity', 45) / 100)),
      zoneLabels: b('zoneLabels', true),
      bosLabels: b('bosLabels', true),
    },
  }
}

export function drawSdAlpha(g: CanvasRenderingContext2D, conv: Converters, rect: Rect, candles: Candle[], model: SdAlphaModel, _ctx: CanvasIndicatorContext): void {
  const n = candles.length
  if (n < 2) return
  const { display: s, result: r } = model
  const right = rect.x + rect.width
  const X = (i: number): number => conv.timeToX(candles[Math.max(0, Math.min(i, n - 1))].time)
  const barW = Math.abs(X(1) - X(0)) || 6

  g.save()
  g.beginPath()
  g.rect(rect.x, rect.y, rect.width, rect.height)
  g.clip()
  g.font = "600 10px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"

  // zones: box from the pivot bar to the right edge (extend.right)
  for (const z of r.zones) {
    const x1 = X(z.start)
    if (x1 > right) continue
    const yTop = conv.priceToY(z.top)
    const yBot = conv.priceToY(z.bottom)
    if (Math.max(yTop, yBot) < rect.y || Math.min(yTop, yBot) > rect.y + rect.height) continue
    const sup = z.side === 'supply'
    g.fillStyle = rgba(sup ? s.supFill : s.demFill, s.alpha)
    g.fillRect(x1, Math.min(yTop, yBot), right - x1, Math.max(1, Math.abs(yBot - yTop)))
    if (s.zoneLabels) {
      g.fillStyle = sup ? s.supText : s.demText
      g.textAlign = 'center'
      g.textBaseline = 'middle'
      g.fillText(sup ? 'SUPPLY' : 'DEMAND', x1 + 3 * barW, (yTop + yBot) / 2)
    }
  }

  // BOS: line at the broken edge from the zone's start to the breaking bar, label at the middle
  for (const m of r.bos) {
    const x1 = X(m.start)
    const x2 = X(m.end)
    if (x2 < rect.x || x1 > right) continue
    const y = Math.round(conv.priceToY(m.price)) + 0.5
    if (y < rect.y || y > rect.y + rect.height) continue
    const sup = m.side === 'supply'
    const c = sup ? s.supBos : s.demBos
    g.strokeStyle = c
    g.lineWidth = 1
    g.beginPath()
    g.moveTo(x1, y)
    g.lineTo(x2, y)
    g.stroke()
    if (s.bosLabels) {
      g.fillStyle = c
      g.textAlign = 'center'
      g.textBaseline = sup ? 'bottom' : 'top'
      g.fillText('BOS', X(Math.round((m.start + m.end) / 2)), sup ? y - 2 : y + 2)
    }
  }
  g.restore()
}
