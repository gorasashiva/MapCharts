// "Order Blocks & Supply/Demand" — Indicators-menu entry ported from 123.txt (Pine v6).
// Math: src/overlays/obSdModel.ts. Drawn through the canvas-indicator hook
// (see CanvasSource in custom-indicators.ts): order-block and supply/demand boxes in the Pine colours,
// with the test count in the label ("Bull OB T2") and optional BOS / CHoCH structure lines, as in the Pine script.
//
// Added to the port (optional, Pine behaviour by default): separate fill opacity for fresh and tested zones.
// Alert conditions from the Pine script are not ported.

import type { Candle, IndicatorDef, IndicatorParam } from '../../src/index'
import type { Converters } from '../../src/drawings/types'
import { OBSD_DEFAULTS, computeObSd, type ObSdResult, type ObSdZone } from '../../src/overlays/obSdModel'
import { COL, colorOpts, PALETTE } from './flyingCpr'
import type { CanvasIndicatorContext } from './shankyCombo'

type Rect = { x: number; y: number; width: number; height: number }

const D = OBSD_DEFAULTS
const toggle = (key: string, label: string, def: boolean, group: string): IndicatorParam => ({ key, label, default: def ? 1 : 0, toggle: true, group })
const num = (key: string, label: string, def: number, group: string, min?: number, max?: number, step?: number): IndicatorParam => ({ key, label, default: def, min, max, step, group })
const pick = (key: string, label: string, def: number, group: string, options: { value: number; label: string }[]): IndicatorParam => ({ key, label, default: def, group, options })

const G_GEN = 'General'
const G_OB = 'Order Blocks'
const G_SD = 'Supply & Demand'
const G_STY = 'Style'

export const obSd: IndicatorDef = {
  id: 'ob_sd_zones',
  label: 'Order Blocks & Supply/Demand Zones',
  shortLabel: 'OB + S/D',
  placement: 'overlay',
  params: [
    num('atrLen', 'ATR length', D.atrLen, G_GEN, 1, 200, 1),
    toggle('showOB', 'Show order blocks', D.showOB, G_GEN),
    toggle('showSD', 'Show supply & demand zones', D.showSD, G_GEN),
    pick('mitMode', 'Mitigation source', D.mitMode === 'Close' ? 0 : 1, G_GEN, [
      { value: 0, label: 'Close' },
      { value: 1, label: 'Wick' },
    ]),
    toggle('freshOnly', 'Fresh zones only (remove after first retest)', D.freshOnly, G_GEN),
    toggle('showMit', 'Keep mitigated zones (greyed out)', false, G_GEN),

    num('swingLen', 'Swing length', D.swingLen, G_OB, 2, 100, 1),
    pick('obEdge', 'OB range', D.obEdge === 'Wick' ? 0 : 1, G_OB, [
      { value: 0, label: 'Wick' },
      { value: 1, label: 'Body' },
    ]),
    num('legMult', 'Min leg size (x ATR)', D.legMult, G_OB, 0, 10, 0.1),
    num('maxOBsize', 'Max OB size (x ATR)', D.maxOBsize, G_OB, 0.5, 20, 0.1),
    num('maxOB', 'Max active OBs per side', D.maxOB, G_OB, 1, 50, 1),
    toggle('showStruct', 'Show BOS / CHoCH', D.showStruct, G_OB),

    num('impMult', 'Impulse min body (x ATR)', D.impMult, G_SD, 0.5, 20, 0.1),
    num('impBodyPct', 'Impulse min body % of range', D.impBodyPct, G_SD, 30, 100, 1),
    num('baseMult', 'Base candle max body (x ATR)', D.baseMult, G_SD, 0.1, 10, 0.05),
    num('maxBase', 'Max base candles', D.maxBase, G_SD, 1, 10, 1),
    toggle('reqFVG', 'Require imbalance (FVG) on departure', D.reqFVG, G_SD),
    pick('sdEdge', 'Proximal edge', D.sdEdge === 'Base Body' ? 0 : 1, G_SD, [
      { value: 0, label: 'Base body' },
      { value: 1, label: 'Base wick' },
    ]),
    num('maxSDsize', 'Max zone size (x ATR)', D.maxSDsize, G_SD, 0.5, 20, 0.1),
    num('maxSD', 'Max active zones per side', D.maxSD, G_SD, 1, 50, 1),

    pick('obBullColor', 'Bullish OB colour', COL.Green, G_STY, colorOpts),
    pick('obBearColor', 'Bearish OB colour', COL.Red, G_STY, colorOpts),
    pick('demandColor', 'Demand zone colour', COL.Blue, G_STY, colorOpts),
    pick('supplyColor', 'Supply zone colour', COL.Orange, G_STY, colorOpts),
    num('freshAlpha', 'Fresh zone fill opacity %', 22, G_STY, 0, 100, 1),
    num('testedAlpha', 'Tested zone fill opacity %', 10, G_STY, 0, 100, 1),
  ],
  compute: () => [],
}

interface Display {
  showMit: boolean
  showStruct: boolean
  bullOB: string
  bearOB: string
  demand: string
  supply: string
  freshA: number
  testedA: number
}

export interface ObSdModel {
  display: Display
  result: ObSdResult
}

const GREY = '#9e9e9e'

const rgba = (hex: string, a: number): string => {
  const v = parseInt(hex.slice(1), 16)
  return `rgba(${(v >> 16) & 255}, ${(v >> 8) & 255}, ${v & 255}, ${a})`
}

export function computeObSdModel(candles: Candle[], p: Record<string, number>, _ctx: CanvasIndicatorContext): ObSdModel {
  const b = (k: string, d: boolean): boolean => (p[k] === undefined ? d : p[k] !== 0)
  const n = (k: string, d: number): number => (Number.isFinite(p[k]) ? p[k] : d)
  const col = (k: string, d: number): string => (PALETTE[Math.round(n(k, d))] ?? PALETTE[d])[1]
  const result = computeObSd(candles, {
    atrLen: Math.max(1, Math.round(n('atrLen', D.atrLen))),
    showOB: b('showOB', D.showOB),
    showSD: b('showSD', D.showSD),
    showStruct: b('showStruct', D.showStruct),
    mitMode: Math.round(n('mitMode', 0)) === 0 ? 'Close' : 'Wick',
    freshOnly: b('freshOnly', D.freshOnly),
    swingLen: Math.max(2, Math.round(n('swingLen', D.swingLen))),
    obEdge: Math.round(n('obEdge', 0)) === 0 ? 'Wick' : 'Body',
    legMult: n('legMult', D.legMult),
    maxOBsize: n('maxOBsize', D.maxOBsize),
    maxOB: Math.max(1, Math.round(n('maxOB', D.maxOB))),
    impMult: n('impMult', D.impMult),
    impBodyPct: n('impBodyPct', D.impBodyPct),
    baseMult: n('baseMult', D.baseMult),
    maxBase: Math.max(1, Math.round(n('maxBase', D.maxBase))),
    reqFVG: b('reqFVG', D.reqFVG),
    sdEdge: Math.round(n('sdEdge', 0)) === 0 ? 'Base Body' : 'Base Wick',
    maxSDsize: n('maxSDsize', D.maxSDsize),
    maxSD: Math.max(1, Math.round(n('maxSD', D.maxSD))),
    minTick: D.minTick,
  })
  return {
    result,
    display: {
      showMit: b('showMit', false),
      showStruct: b('showStruct', D.showStruct),
      bullOB: col('obBullColor', COL.Green),
      bearOB: col('obBearColor', COL.Red),
      demand: col('demandColor', COL.Blue),
      supply: col('supplyColor', COL.Orange),
      freshA: Math.min(1, Math.max(0, n('freshAlpha', 22) / 100)),
      testedA: Math.min(1, Math.max(0, n('testedAlpha', 10) / 100)),
    },
  }
}

export function drawObSd(g: CanvasRenderingContext2D, conv: Converters, rect: Rect, candles: Candle[], model: ObSdModel, _ctx: CanvasIndicatorContext): void {
  const n = candles.length
  if (n < 3) return
  const { display: s, result: r } = model
  const right = rect.x + rect.width
  const last = n - 1
  const X = (i: number): number => conv.timeToX(candles[Math.max(0, Math.min(i, last))].time)
  const priceY = (v: number): number => Math.round(conv.priceToY(v)) + 0.5
  const inView = (y: number): boolean => y >= rect.y && y <= rect.y + rect.height

  // Pine deletes a zone's box when it is pushed out of the list, and on mitigation / fresh-removal unless showMit is on
  const visible = (z: ObSdZone): boolean => {
    if (z.endReason === 'overflow') return false
    if (z.endReason === null) return true
    return s.showMit
  }

  g.save()
  g.beginPath()
  g.rect(rect.x, rect.y, rect.width, rect.height)
  g.clip()

  g.font = "600 10px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"
  g.textBaseline = 'top'
  g.textAlign = 'left'

  for (const z of r.zones) {
    if (!visible(z)) continue
    const x1 = X(z.left)
    const x2 = X(z.endIdx ?? last)
    if (x2 < rect.x || x1 > right) continue
    const yTop = priceY(z.top)
    const yBot = priceY(z.bot)
    const y = Math.min(yTop, yBot)
    const h = Math.abs(yBot - yTop)
    const dead = z.endReason !== null
    const base = dead ? GREY : z.kind === 'ob' ? (z.bull ? s.bullOB : s.bearOB) : z.bull ? s.demand : s.supply
    const fill = dead ? 0.08 : z.tests > 0 ? s.testedA : s.freshA
    g.fillStyle = rgba(base, fill)
    g.fillRect(x1, y, x2 - x1, h)
    g.strokeStyle = rgba(base, dead ? 0.5 : 1)
    g.lineWidth = 1
    g.setLineDash(dead ? [2, 2] : [])
    g.strokeRect(x1, y, x2 - x1, h)
    g.setLineDash([])

    // label as in Pine: the tag, with the test count once tested
    if (!dead && y >= rect.y && y <= rect.y + rect.height) {
      const text = z.tests > 0 ? `${z.tag} T${z.tests}` : z.tag
      g.fillStyle = base
      g.fillText(text, Math.max(x1 + 3, rect.x + 2), y + 2)
    }
  }

  if (s.showStruct) {
    g.font = "600 9px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"
    g.textBaseline = 'middle'
    g.textAlign = 'center'
    for (const st of r.structure) {
      const x1 = X(st.fromIndex)
      const x2 = X(st.index)
      const y = priceY(st.price)
      if (x2 < rect.x || x1 > right || !inView(y)) continue
      const colr = st.bull ? s.bullOB : s.bearOB
      g.strokeStyle = rgba(colr, 0.9)
      g.lineWidth = 1
      g.setLineDash([2, 3])
      g.beginPath()
      g.moveTo(x1, y)
      g.lineTo(x2, y)
      g.stroke()
      g.setLineDash([])
      g.fillStyle = colr
      g.fillText(st.choch ? 'CHoCH' : 'BOS', (x1 + x2) / 2, y + (st.bull ? -8 : 8))
    }
  }

  g.restore()
}
