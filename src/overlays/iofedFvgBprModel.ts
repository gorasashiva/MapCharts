/**
 * IOFED + FVG + BPR — port of 122.txt (Pine v5 "IOFED + FVG + BPR Signals").
 *
 * Pure — no DOM / engine. Bar i uses bars <= i only.
 *
 * FVG (3-candle gap, confirmed on the bar close):
 *   bull at i: low[i] > high[i-2], gap = low[i] - high[i-2] >= ATR14 * minGapAtr, and (requireDisp: close[i-1] > open[i-1])
 *   bear at i: high[i] < low[i-2], gap = low[i-2] - high[i] >= ATR14 * minGapAtr, and (requireDisp: close[i-1] < open[i-1])
 * BPR: the overlap of a new gap with an opposite-direction gap that formed within bprLookback bars (dead ones still count
 *   while they are in the list).
 * Mitigated: bull when close < bottom, bear when close > top. Expired: age > maxAge. Both mark the zone dead.
 * Dead zones leave the list once age > bprLookback. The list holds at most maxFvgs (oldest shifted out).
 * IOFED entry: not on the formation bar; not used before; in line with bias (close vs EMA of biasLen on the chart TF).
 *   Buy:  low <= top and close > bottom, partial (low > bottom), bullish candle.   Stop = gap bottom.
 *   Sell: high >= bottom and close < top, partial (high < top), bearish candle.   Stop = gap top.
 *   Pine loops newest to oldest and keeps the last assignment, so the OLDEST qualifying zone is the one reported.
 *   Every zone that qualifies is marked used.
 *
 * Omitted from the Pine: the bias timeframe input (bias is always on the chart timeframe) and drawing.
 */

export interface IofedBar {
  time: number
  open: number
  high: number
  low: number
  close: number
}

export interface IofedFvgOptions {
  minGapAtr: number
  requireDisp: boolean
  maxFvgs: number
  maxAge: number
  bprLookback: number
  reqBpr: boolean
  reqPartial: boolean
  reqReject: boolean
  useBias: boolean
  biasLen: number
}

export const IOFED_FVG_DEFAULTS: IofedFvgOptions = {
  minGapAtr: 0.1,
  requireDisp: true,
  maxFvgs: 40,
  maxAge: 60,
  bprLookback: 20,
  reqBpr: false,
  reqPartial: true,
  reqReject: true,
  useBias: true,
  biasLen: 50,
}

const ATR_LEN = 14

export interface FvgZone {
  /** Creation order, also the index in the result array. */
  id: number
  dir: 1 | -1
  top: number
  bottom: number
  /** Bar the gap formed on (the 3rd candle). The Pine box starts at born - 2. */
  born: number
  hasBpr: boolean
  bprTop: number | null
  bprBottom: number | null
  used: boolean
  /** Bar it was mitigated or expired on, or null while alive. */
  deadAt: number | null
  /** Bar it was dropped from the list (dead for > bprLookback bars, or pushed out by maxFvgs); null while listed. */
  removedAt: number | null
  /** true when pushed out by maxFvgs (the Pine script deletes its boxes even when mitigated zones are kept). */
  overflow: boolean
}

export interface IofedSignal {
  index: number
  side: 1 | -1
  zone: number
  /** Buy: gap bottom; sell: gap top. */
  stop: number
  zoneTop: number
  zoneBottom: number
  bpr: boolean
}

export interface IofedFvgResult {
  zones: FvgZone[]
  signals: IofedSignal[]
  atr: number[]
  ema: number[]
}

/** ta.atr: RMA of the true range, seeded with the simple mean of the first `len` true ranges. NaN before that. */
export function atrSeries(bars: IofedBar[], len: number): number[] {
  const n = bars.length
  const out = new Array<number>(n).fill(NaN)
  const tr = bars.map((b, i) =>
    i === 0 ? b.high - b.low : Math.max(b.high - b.low, Math.abs(b.high - bars[i - 1].close), Math.abs(b.low - bars[i - 1].close)),
  )
  if (n < len) return out
  let sum = 0
  for (let i = 0; i < len; i++) sum += tr[i]
  let prev = sum / len
  out[len - 1] = prev
  for (let i = len; i < n; i++) {
    prev = (prev * (len - 1) + tr[i]) / len
    out[i] = prev
  }
  return out
}

/** ta.ema of close: seeded with the simple mean of the first `len` closes. NaN before that. */
export function emaSeries(bars: IofedBar[], len: number): number[] {
  const n = bars.length
  const out = new Array<number>(n).fill(NaN)
  if (n < len) return out
  let sum = 0
  for (let i = 0; i < len; i++) sum += bars[i].close
  let prev = sum / len
  out[len - 1] = prev
  const a = 2 / (len + 1)
  for (let i = len; i < n; i++) {
    prev = prev + a * (bars[i].close - prev)
    out[i] = prev
  }
  return out
}

export function computeIofedFvg(bars: IofedBar[], o: IofedFvgOptions = IOFED_FVG_DEFAULTS): IofedFvgResult {
  const atr = atrSeries(bars, ATR_LEN)
  const ema = emaSeries(bars, o.biasLen)
  const zones: FvgZone[] = []
  // the Pine `fvgs` array, oldest first
  const list: FvgZone[] = []
  const signals: IofedSignal[] = []

  const addFvg = (dir: 1 | -1, top: number, bottom: number, i: number): void => {
    const f: FvgZone = {
      id: zones.length, dir, top, bottom, born: i, hasBpr: false, bprTop: null, bprBottom: null,
      used: false, deadAt: null, removedAt: null, overflow: false,
    }
    for (const g of list) {
      if (g.dir === -dir && i - g.born <= o.bprLookback && !f.hasBpr) {
        const oTop = Math.min(top, g.top)
        const oBot = Math.max(bottom, g.bottom)
        if (oTop > oBot) {
          f.hasBpr = true
          f.bprTop = oTop
          f.bprBottom = oBot
        }
      }
    }
    zones.push(f)
    list.push(f)
    if (list.length > o.maxFvgs) {
      const old = list.shift() as FvgZone
      old.removedAt = i
      old.overflow = true
    }
  }

  for (let i = 0; i < bars.length; i++) {
    const b = bars[i]
    const a = atr[i]
    const bias = ema[i]

    // FVG detection first, as in the Pine script
    if (i >= 2 && Number.isFinite(a)) {
      const prev = bars[i - 1]
      const p2 = bars[i - 2]
      const bullGap = b.low > p2.high && b.low - p2.high >= a * o.minGapAtr && (!o.requireDisp || prev.close > prev.open)
      const bearGap = b.high < p2.low && p2.low - b.high >= a * o.minGapAtr && (!o.requireDisp || prev.close < prev.open)
      if (bullGap) addFvg(1, b.low, p2.high, i)
      if (bearGap) addFvg(-1, p2.low, b.high, i)
    }

    // Biased only once the EMA exists (Pine's na compares false, so no bias before that)
    const bullBias = !o.useBias || (Number.isFinite(bias) && b.close > bias)
    const bearBias = !o.useBias || (Number.isFinite(bias) && b.close < bias)

    let buy: FvgZone | null = null
    let sell: FvgZone | null = null

    // newest to oldest, like Pine's `for i = size-1 to 0`; each qualifying zone overwrites the signal, so the oldest wins
    for (let idx = list.length - 1; idx >= 0; idx--) {
      const f = list[idx]
      const age = i - f.born
      if (f.deadAt === null) {
        const mitigated = (f.dir === 1 && b.close < f.bottom) || (f.dir === -1 && b.close > f.top)
        const expired = age > o.maxAge
        if (mitigated || expired) {
          f.deadAt = i
          continue
        }
        if (age >= 1 && !f.used && (!o.reqBpr || f.hasBpr)) {
          if (f.dir === 1 && bullBias) {
            const tapped = b.low <= f.top && b.close > f.bottom
            const partial = !o.reqPartial || b.low > f.bottom
            const reject = !o.reqReject || b.close > b.open
            if (tapped && partial && reject) {
              buy = f
              f.used = true
            }
          } else if (f.dir === -1 && bearBias) {
            const tapped = b.high >= f.bottom && b.close < f.top
            const partial = !o.reqPartial || b.high < f.top
            const reject = !o.reqReject || b.close < b.open
            if (tapped && partial && reject) {
              sell = f
              f.used = true
            }
          }
        }
      } else if (age > o.bprLookback) {
        f.removedAt = i
        list.splice(idx, 1)
      }
    }

    if (buy) {
      signals.push({ index: i, side: 1, zone: buy.id, stop: buy.bottom, zoneTop: buy.top, zoneBottom: buy.bottom, bpr: buy.hasBpr })
    }
    if (sell) {
      signals.push({ index: i, side: -1, zone: sell.id, stop: sell.top, zoneTop: sell.top, zoneBottom: sell.bottom, bpr: sell.hasBpr })
    }
  }
  return { zones, signals, atr, ema }
}
