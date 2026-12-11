/**
 * S&D Alpha — Supply Demand BOS. Port of "S&D.pine" ("S&D Alpha - Supply Demand BOS [Fixed]").
 *
 * On every bar, in the Pine script's order:
 *   1. Break check: a supply zone breaks when the CLOSE goes above its top, a demand zone when the close goes
 *      below its bottom. The zone is removed and a BOS line is drawn at that edge from the zone's start bar to
 *      the breaking bar.
 *   2. New zones from confirmed swing pivots (`swingLen` bars each side, so known `swingLen` bars late, drawn back
 *      at the pivot bar). Thickness = ATR(atrLen) at the pivot bar × widthMult / 10.
 *        supply: top = pivot high, bottom = top − thickness
 *        demand: bottom = pivot low, top = bottom + thickness
 *      A zone whose middle is within 2 ATR of an existing same-side zone's middle is skipped. Only the newest
 *      `keepN` zones per side are kept; the oldest is dropped (no BOS).
 *
 * ATR is Pine's ta.atr (Wilder RMA seeded with an SMA); while it is not yet defined the thickness is 0 and no zone
 * is made, as nz(atr[swingLen]) does in the script. Pivots follow ta.pivothigh / ta.pivotlow: strictly beyond
 * the bars on the left, not exceeded on the right. Pine keeps at most 500 lines and labels, so only the newest
 * 500 BOS marks are returned. Pure — no DOM / engine.
 */

export interface SdBar {
  high: number
  low: number
  close: number
}

export interface SdAlphaOptions {
  swingLen: number
  keepN: number
  widthMult: number
  atrLen: number
}

export const SD_ALPHA_DEFAULTS: SdAlphaOptions = { swingLen: 10, keepN: 20, widthMult: 2.5, atrLen: 50 }

export interface SdZone {
  side: 'supply' | 'demand'
  top: number
  bottom: number
  /** Pivot bar: where the box starts. */
  start: number
  /** Bar on which the pivot was confirmed and the zone created. */
  createdAt: number
}

export interface SdBos {
  side: 'supply' | 'demand'
  /** Price of the broken edge (supply: top, demand: bottom). */
  price: number
  start: number
  /** Bar whose close broke the zone. */
  end: number
}

export interface SdAlphaResult {
  /** Zones still unbroken at the last bar (oldest first). */
  zones: SdZone[]
  /** Break-of-structure marks, oldest first, at most 500. */
  bos: SdBos[]
}

const MAX_BOS = 500

export function sdAtr(bars: SdBar[], length: number): number[] {
  const out = new Array<number>(bars.length).fill(Number.NaN)
  let sum = 0
  let prev = Number.NaN
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i]
    const tr = i === 0 ? b.high - b.low : Math.max(b.high - b.low, Math.abs(b.high - bars[i - 1].close), Math.abs(b.low - bars[i - 1].close))
    if (i < length) {
      sum += tr
      if (i === length - 1) prev = sum / length
    } else prev = (prev * (length - 1) + tr) / length
    if (i >= length - 1) out[i] = prev
  }
  return out
}

function pivotHigh(bars: SdBar[], c: number, side: number): boolean {
  const p = bars[c].high
  for (let i = c - side; i < c; i++) if (bars[i].high >= p) return false
  for (let i = c + 1; i <= c + side; i++) if (bars[i].high > p) return false
  return true
}

function pivotLow(bars: SdBar[], c: number, side: number): boolean {
  const p = bars[c].low
  for (let i = c - side; i < c; i++) if (bars[i].low <= p) return false
  for (let i = c + 1; i <= c + side; i++) if (bars[i].low < p) return false
  return true
}

export function computeSdAlpha(bars: SdBar[], options: SdAlphaOptions = SD_ALPHA_DEFAULTS): SdAlphaResult {
  const swing = Math.max(2, Math.floor(options.swingLen))
  const keep = Math.max(1, Math.min(100, Math.floor(options.keepN)))
  const width = Math.max(0.1, options.widthMult)
  const atr = sdAtr(bars, Math.max(1, Math.floor(options.atrLen)))
  const sup: SdZone[] = []
  const dem: SdZone[] = []
  const bos: SdBos[] = []

  const checkBreak = (arr: SdZone[], isSup: boolean, i: number): void => {
    const close = bars[i].close
    for (let k = arr.length - 1; k >= 0; k--) {
      const z = arr[k]
      if (isSup ? close > z.top : close < z.bottom) {
        bos.push({ side: z.side, price: isSup ? z.top : z.bottom, start: z.start, end: i })
        arr.splice(k, 1)
      }
    }
  }

  const addZone = (arr: SdZone[], isSup: boolean, lvl: number, thick: number, start: number, atrNow: number, i: number): void => {
    const top = isSup ? lvl : lvl + thick
    const bottom = isSup ? lvl - thick : lvl
    const mid = (top + bottom) / 2
    for (const z of arr) if (Math.abs((z.top + z.bottom) / 2 - mid) < 2 * atrNow) return
    arr.push({ side: isSup ? 'supply' : 'demand', top, bottom, start, createdAt: i })
    if (arr.length > keep) arr.shift()
  }

  for (let i = 0; i < bars.length; i++) {
    checkBreak(sup, true, i)
    checkBreak(dem, false, i)
    const c = i - swing
    if (c - swing < 0) continue
    const atrThen = Number.isFinite(atr[c]) ? atr[c] : 0
    const thick = (atrThen * width) / 10
    if (!(thick > 0)) continue
    if (pivotHigh(bars, c, swing)) addZone(sup, true, bars[c].high, thick, c, atrThen, i)
    if (pivotLow(bars, c, swing)) addZone(dem, false, bars[c].low, thick, c, atrThen, i)
  }

  return { zones: [...sup, ...dem].sort((a, b) => a.start - b.start), bos: bos.slice(-MAX_BOS) }
}
