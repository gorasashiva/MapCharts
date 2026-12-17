// Lower-timeframe RZ trades with a candle-close confirmation and a daily / weekly CPR filter.
//
// Rule (one position at a time per symbol and timeframe):
//   1. RZ label on the timeframe `tf` (its own candles), then a same-side arrow within 3 candles of the label (the
//      label candle included), as in the live RZ rules.
//   2. Entry: the first later candle that closes above the arrow candle's high (buy) or below its low (sell), before
//      an opposite arrow appears. Entry at that close.
//   3. Filter (optional): the RZ label price sits within 0.1% of a support level (buy) or resistance level (sell),
//      from the previous day's or previous week's CPR / pivots (`cpr` = 'daily' | 'weekly' | 'either' | 'none').
//   4. Stop: the RZ swing (the zone price, or the lowest low / highest high since the label, whichever is further).
//   5. Exit: 50% at the first opposite bulb on `tf`. The rest at the first opposite RZ label + arrow (its candle close),
//      or at the stop if that comes first.
// The stop is checked on the 5m candles here; the bot also checks it live between closes.

import { MTF_DEFAULTS, RZ_ARROW_DEFAULTS, fSwing, rsiSmaArrows, rzSnapshots, type MtfBar, type RzTf } from './bulbArrowMtfModel.ts'

const H = 3600_000
const DAY = 24 * H
const TOL = 0.001

export type CprMode = 'none' | 'daily' | 'weekly' | 'either'

export interface RzConfirmTrade {
  side: 1 | -1
  tf: string
  /** Entry candle close. */
  entryT: number
  entry: number
  stop: number
  /** Opposite bulb: its candle close (50% out). Null if none yet. */
  partialT: number | null
  partialPx: number | null
  /** Final exit: time and price, null while open. */
  exitT: number | null
  exitPx: number | null
  exitReason: 'reverse' | 'stop' | null
  /** Points per one unit of position: 50% at the bulb, the rest at the final exit (or 100% at the final exit if no bulb). */
  pts: number | null
  /** Arrow candle that completed the setup. */
  arrowT: number
  /** RZ label price the entry was filtered on. */
  rzPrice: number
  /** The CPR level the label sat on, if the filter was on. */
  cprLevel: number | null
}

interface Hlc { H: number; L: number; C: number }

function aggregate(bars: MtfBar[], key: (t: number) => number): Map<number, Hlc> {
  const m = new Map<number, Hlc>()
  for (const b of bars) {
    const k = key(b.time)
    const c = m.get(k)
    if (!c) m.set(k, { H: b.high, L: b.low, C: b.close })
    else { c.H = Math.max(c.H, b.high); c.L = Math.min(c.L, b.low); c.C = b.close }
  }
  return m
}

/** Support and resistance levels from one period's high / low / close (standard CPR and pivots). */
function levels(x: Hlc): { support: number[]; resistance: number[] } {
  const P = (x.H + x.L + x.C) / 3
  const BC = (x.H + x.L) / 2
  const TC = 2 * P - BC
  return { support: [2 * P - x.H, P - (x.H - x.L), BC], resistance: [2 * P - x.L, P + (x.H - x.L), TC] }
}

/** CPR support / resistance for a time, from the previous completed day or week (UTC; weeks start Monday). */
export function cprLevelsAt(h1: MtfBar[]): (t: number, daily: boolean) => { support: number[]; resistance: number[] } | null {
  const days = aggregate(h1, (t) => Math.floor(t / DAY))
  const weeks = aggregate(h1, (t) => Math.floor((Math.floor(t / DAY) + 3) / 7))
  return (t, daily) => {
    const x = daily ? days.get(Math.floor(t / DAY) - 1) : weeks.get(Math.floor((Math.floor(t / DAY) + 3) / 7) - 1)
    return x ? levels(x) : null
  }
}

function cprHit(price: number, lv: { support: number[]; resistance: number[] } | null, side: number): number | null {
  if (!lv) return null
  const list = side === 1 ? lv.support : lv.resistance
  return list.find((v) => Math.abs(price - v) <= TOL * price) ?? null
}

/**
 * Every lower-timeframe trade on `label` (the RZ label and arrow timeframe, e.g. 5m or 15m), stop-checked on `fine` (5m).
 * `h1` = closed 1H candles, used only for the CPR levels. An open trade is returned with exitT null.
 */
export function rzConfirmTrades(label: RzTf, fine: RzTf, h1: MtfBar[], cpr: CprMode): RzConfirmTrade[] {
  const tf = label.tfMs
  const xb = label.bars
  const arrows = rsiSmaArrows(xb, RZ_ARROW_DEFAULTS.arrowRsiLen, RZ_ARROW_DEFAULTS.arrowSmaLen)
  const snaps = new Map(rzSnapshots(label, fine, MTF_DEFAULTS).map((z) => [z.t, z]))
  const sw = fSwing(xb, tf, MTF_DEFAULTS.bulbRsiLen, MTF_DEFAULTS.obLevel, MTF_DEFAULTS.osLevel)
  const bulb = new Map<number, number>()
  for (let i = 0; i < sw.length; i++) if (sw[i].st && sw[i].st !== (i ? sw[i - 1].st : 0)) bulb.set(xb[i].time + tf, sw[i].st)
  const levelsAt = cprLevelsAt(h1)
  // null = filter off, false = filter on and no level, otherwise the level hit
  const cprPass = (price: number, t: number, side: number): number | null | false => {
    if (cpr === 'none') return null
    const d = cprHit(price, levelsAt(t, true), side)
    const w = cprHit(price, levelsAt(t, false), side)
    if (cpr === 'daily') return d ?? false
    if (cpr === 'weekly') return w ?? false
    return d ?? w ?? false
  }
  const setupAt = (k: number, side: number): { price: number; rzT: number } | null => {
    if (arrows[k] !== side) return null
    const ck = xb[k].time + tf
    const z = snaps.get(ck)
    if (!z || z.st !== (side === 1 ? 2 : 1)) return null
    const rzT = Math.ceil(z.labelT / tf) * tf
    const n = Math.round((ck - rzT) / tf)
    return n >= 0 && n <= 3 ? { price: z.price, rzT } : null
  }
  const fineIn = (ck: number) => fine.bars.filter((f) => f.time + fine.tfMs <= ck && f.time + fine.tfMs > ck - tf)
  const out: RzConfirmTrade[] = []
  let pos: RzConfirmTrade | null = null
  const arm: ({ hi: number; lo: number; price: number; rzT: number; arrowT: number } | null)[] = [null, null]
  const idx = (side: number) => (side === 1 ? 0 : 1)
  const finish = (exitT: number, exitPx: number, reason: 'reverse' | 'stop') => {
    if (!pos) return
    const remain = pos.partialPx === null ? 1 : 0.5
    pos.exitT = exitT
    pos.exitPx = exitPx
    pos.exitReason = reason
    pos.pts = (pos.partialPx === null ? 0 : 0.5 * (pos.partialPx - pos.entry) * pos.side) + remain * (exitPx - pos.entry) * pos.side
    out.push(pos)
    pos = null
  }
  for (let k = 0; k < xb.length; k++) {
    const ck = xb[k].time + tf
    if (pos) {
      // stop on 5m candles inside this bar, before any bulb or reversal at this close
      for (const f of fineIn(ck)) {
        const fc = f.time + fine.tfMs
        if (fc <= pos.entryT) continue
        const hit = pos.side === 1 ? f.low <= pos.stop : f.high >= pos.stop
        if (hit) { finish(fc, pos.stop, 'stop'); break }
      }
    }
    if (pos) {
      const p = pos as RzConfirmTrade
      if (p.partialPx === null && bulb.get(ck) === (p.side === 1 ? 1 : 2)) {
        p.partialT = ck
        p.partialPx = xb[k].close
      }
      if (setupAt(k, -p.side)) finish(ck, xb[k].close, 'reverse')
    }
    if (!pos) for (const side of [1, -1] as const) {
      const a = arm[idx(side)]
      if (!a) continue
      if (arrows[k] === -side) { arm[idx(side)] = null; continue }
      if (!(side === 1 ? xb[k].close > a.hi : xb[k].close < a.lo)) continue
      arm[idx(side)] = null
      const entry = xb[k].close
      const cprRes = cprPass(a.price, ck, side)
      if (cprRes === false) continue
      let stop = a.price
      for (let m = k; m >= 0 && xb[m].time + tf >= a.rzT; m--) stop = side === 1 ? Math.min(stop, xb[m].low) : Math.max(stop, xb[m].high)
      if (side === 1 ? entry <= stop : entry >= stop) continue
      pos = { side, tf: label.name, entryT: ck, entry, stop, partialT: null, partialPx: null, exitT: null, exitPx: null, exitReason: null, pts: null, arrowT: a.arrowT, rzPrice: a.price, cprLevel: cprRes }
      break
    }
    if (!pos) for (const side of [1, -1] as const) {
      if (arm[idx(side)]) continue
      const r = setupAt(k, side)
      if (r) arm[idx(side)] = { hi: xb[k].high, lo: xb[k].low, price: r.price, rzT: r.rzT, arrowT: xb[k].time }
    }
  }
  if (pos) out.push(pos)
  return out
}
