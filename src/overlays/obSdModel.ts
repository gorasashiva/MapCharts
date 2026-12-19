/**
 * Order Blocks & Supply/Demand Zones [Forex] — port of 123.txt (Pine v6).
 *
 * Pure — no DOM / engine. Bar i uses bars <= i only. Zones are created on the bar close, so nothing repaints.
 *
 * Structure: pivot high/low with swingLen bars each side, confirmed swingLen bars late. A close above the last pivot high
 *   (below the last pivot low) is a break. The bull OB is the lowest-low candle between the pivot and the break bar
 *   (the bear OB is the highest-high candle). It is kept only if the leg from the OB to the swing is >= legMult * ATR.
 * Supply/Demand: a strong impulse candle (body >= impMult * ATR and body / range >= impBodyPct %) preceded by up to maxBase
 *   base candles (body <= baseMult * ATR and range <= 1.5 * ATR). A bull impulse must close above the base high; a bear
 *   impulse must close below the base low. With reqFVG it also needs an imbalance (bull: low > high[2]; bear: high < low[2]).
 * Overlap: a new zone is skipped if it overlaps an active zone of the same kind. A list holds at most maxOB / maxSD zones.
 * Mitigation: broken when a close (or wick, per mitMode) goes through the far edge. A new test is a bar that enters the zone
 *   from outside. freshOnly removes a zone on its first test.
 *
 * Omitted from the Pine: alert conditions. The mintick comparison uses `minTick` (default 0). Alerts are not ported.
 */

import { atrSeries, type IofedBar } from './iofedFvgBprModel'

export interface ObSdOptions {
  atrLen: number
  showOB: boolean
  showSD: boolean
  showStruct: boolean
  mitMode: 'Close' | 'Wick'
  freshOnly: boolean
  swingLen: number
  obEdge: 'Wick' | 'Body'
  legMult: number
  maxOBsize: number
  maxOB: number
  impMult: number
  impBodyPct: number
  baseMult: number
  maxBase: number
  reqFVG: boolean
  sdEdge: 'Base Body' | 'Base Wick'
  maxSDsize: number
  maxSD: number
  minTick: number
}

export const OBSD_DEFAULTS: ObSdOptions = {
  atrLen: 14,
  showOB: true,
  showSD: true,
  showStruct: false,
  mitMode: 'Close',
  freshOnly: false,
  swingLen: 8,
  obEdge: 'Wick',
  legMult: 1.5,
  maxOBsize: 3.0,
  maxOB: 6,
  impMult: 1.6,
  impBodyPct: 60,
  baseMult: 0.5,
  maxBase: 5,
  reqFVG: true,
  sdEdge: 'Base Body',
  maxSDsize: 2.5,
  maxSD: 6,
  minTick: 0,
}

export interface ObSdZone {
  /** Creation order, also the index in the result array. */
  id: number
  kind: 'ob' | 'sd'
  bull: boolean
  /** Pine label: "Bull OB", "Bear OB", "Demand RBR", "Demand DBR", "Supply RBD", "Supply DBD". */
  tag: string
  top: number
  bot: number
  /** Bar the box starts on (the OB candle, or the first base candle for S/D). */
  left: number
  tests: number
  inside: boolean
  /** Bar the zone left the active list, or null while active. */
  endIdx: number | null
  endReason: 'mitigated' | 'fresh' | 'overflow' | null
}

export interface ObSdStructure {
  index: number
  price: number
  fromIndex: number
  bull: boolean
  choch: boolean
}

export interface ObSdResult {
  zones: ObSdZone[]
  structure: ObSdStructure[]
  atr: number[]
}

export function computeObSd(bars: IofedBar[], o: ObSdOptions = OBSD_DEFAULTS): ObSdResult {
  const n = bars.length
  const atr = atrSeries(bars, o.atrLen)
  const zones: ObSdZone[] = []
  const structure: ObSdStructure[] = []

  // active lists, oldest first (the Pine arrays)
  const obBull: ObSdZone[] = []
  const obBear: ObSdZone[] = []
  const sdDemand: ObSdZone[] = []
  const sdSupply: ObSdZone[] = []

  const addZone = (arr: ObSdZone[], top: number, bot: number, left: number, bull: boolean, kind: 'ob' | 'sd', tag: string, maxN: number, i: number): void => {
    for (const z of arr) if (bot < z.top && top > z.bot) return
    const b = bars[i]
    const z: ObSdZone = {
      id: zones.length, kind, bull, tag, top, bot, left, tests: 0,
      inside: bull ? b.low <= top : b.high >= bot,
      endIdx: null, endReason: null,
    }
    zones.push(z)
    arr.push(z)
    if (arr.length > maxN) {
      const old = arr.shift() as ObSdZone
      old.endIdx = i
      old.endReason = 'overflow'
    }
  }

  const processZones = (arr: ObSdZone[], bull: boolean, i: number): void => {
    const b = bars[i]
    for (let idx = arr.length - 1; idx >= 0; idx--) {
      const z = arr[idx]
      const src = o.mitMode === 'Close' ? b.close : bull ? b.low : b.high
      const broken = bull ? src < z.bot : src > z.top
      const inZone = bull ? b.low <= z.top : b.high >= z.bot
      if (!broken && inZone && !z.inside) z.tests++
      z.inside = inZone
      if (broken || (o.freshOnly && z.tests > 0)) {
        z.endIdx = i
        z.endReason = broken ? 'mitigated' : 'fresh'
        arr.splice(idx, 1)
      }
    }
  }

  // [top, bottom, ok] for the candle at absolute index k
  const obRange = (k: number, atrV: number): [number, number, boolean] => {
    const c = bars[k]
    let t = c.high
    let bt = c.low
    if (o.obEdge === 'Body' || t - bt > o.maxOBsize * atrV) {
      t = Math.max(c.open, c.close)
      bt = Math.min(c.open, c.close)
    }
    const ok = t - bt > o.minTick && t - bt <= o.maxOBsize * atrV
    return [t, bt, ok]
  }

  // absolute index of the extreme low (or high) among bars i-len..i; ties keep the most recent bar
  const findExt = (i: number, len: number, wantLow: boolean): number => {
    let ext = wantLow ? Infinity : -Infinity
    let idx = i
    for (let k = 0; k <= len; k++) {
      const j = i - k
      if (j < 0) break
      const v = wantLow ? bars[j].low : bars[j].high
      if (wantLow ? v < ext : v > ext) {
        ext = v
        idx = j
      }
    }
    return idx
  }

  const baseOK = (j: number, atrV: number): boolean => {
    const c = bars[j]
    return Math.abs(c.close - c.open) <= o.baseMult * atrV && c.high - c.low <= 1.5 * atrV
  }

  // pivot centred on j, confirmed at j + swingLen; ties with the window count as pivots (Pine's pivothigh/low)
  const L = o.swingLen
  const isPivotHigh = (j: number): boolean => {
    for (let k = j - L; k <= j + L; k++) if (bars[k].high > bars[j].high) return false
    return true
  }
  const isPivotLow = (j: number): boolean => {
    for (let k = j - L; k <= j + L; k++) if (bars[k].low < bars[j].low) return false
    return true
  }

  let upSwing = NaN
  let upBar = -1
  let upCrossed = true
  let dnSwing = NaN
  let dnBar = -1
  let dnCrossed = true
  let trend = 0

  for (let i = 0; i < n; i++) {
    const b = bars[i]

    // pivots are registered before the bar's structure checks, as in Pine
    const j = i - L
    if (j - L >= 0) {
      if (isPivotHigh(j)) {
        upSwing = bars[j].high
        upBar = j
        upCrossed = false
      }
      if (isPivotLow(j)) {
        dnSwing = bars[j].low
        dnBar = j
        dnCrossed = false
      }
    }

    const atrV = atr[i]
    if (!Number.isFinite(atrV)) continue

    // 1) update existing zones first, so a new zone is not tested on its own bar
    processZones(obBull, true, i)
    processZones(obBear, false, i)
    processZones(sdDemand, true, i)
    processZones(sdSupply, false, i)

    // 2) bullish break: last pivot high closed through
    if (!Number.isNaN(upSwing) && !upCrossed && b.close > upSwing) {
      upCrossed = true
      const choch = trend === -1
      trend = 1
      if (o.showStruct) structure.push({ index: i, price: upSwing, fromIndex: upBar, bull: true, choch })
      if (o.showOB) {
        const k = findExt(i, Math.min(i - upBar, 400), true)
        const [t, bt, ok] = obRange(k, atrV)
        if (ok && upSwing - bars[k].low >= o.legMult * atrV) addZone(obBull, t, bt, k, true, 'ob', 'Bull OB', o.maxOB, i)
      }
    }

    // 3) bearish break: last pivot low closed through
    if (!Number.isNaN(dnSwing) && !dnCrossed && b.close < dnSwing) {
      dnCrossed = true
      const choch = trend === 1
      trend = -1
      if (o.showStruct) structure.push({ index: i, price: dnSwing, fromIndex: dnBar, bull: false, choch })
      if (o.showOB) {
        const k = findExt(i, Math.min(i - dnBar, 400), false)
        const [t, bt, ok] = obRange(k, atrV)
        if (ok && bars[k].high - dnSwing >= o.legMult * atrV) addZone(obBear, t, bt, k, false, 'ob', 'Bear OB', o.maxOB, i)
      }
    }

    // 4) supply / demand: base candles, then a strong impulse
    if (o.showSD) {
      const body0 = Math.abs(b.close - b.open)
      const rng0 = b.high - b.low
      const strong = rng0 > 0 && body0 >= o.impMult * atrV && body0 / rng0 >= o.impBodyPct / 100
      if (strong) {
        let cnt = 0
        for (let x = 1; x <= o.maxBase; x++) {
          const q = i - x
          if (q < 0) break
          if (baseOK(q, atrV)) cnt++
          else break
        }
        if (cnt >= 1) {
          let bH = bars[i - 1].high
          let bL = bars[i - 1].low
          let bBodyH = Math.max(bars[i - 1].open, bars[i - 1].close)
          let bBodyL = Math.min(bars[i - 1].open, bars[i - 1].close)
          for (let x = 2; x <= cnt; x++) {
            const q = bars[i - x]
            bH = Math.max(bH, q.high)
            bL = Math.min(bL, q.low)
            bBodyH = Math.max(bBodyH, q.open, q.close)
            bBodyL = Math.min(bBodyL, q.open, q.close)
          }
          // the candle before the base decides the leg direction (close[n+1] vs open[n+1])
          const legIdx = i - cnt - 1
          const legUp = legIdx >= 0 && bars[legIdx].close > bars[legIdx].open
          if (b.close > b.open) {
            const brk = b.close > bH
            const fvg = !o.reqFVG || (i >= 2 && b.low > bars[i - 2].high)
            const zTop = o.sdEdge === 'Base Body' ? bBodyH : bH
            const zBot = bL
            if (brk && fvg && zTop - zBot > o.minTick && zTop - zBot <= o.maxSDsize * atrV) {
              addZone(sdDemand, zTop, zBot, i - cnt, true, 'sd', 'Demand ' + (legUp ? 'RBR' : 'DBR'), o.maxSD, i)
            }
          } else {
            const brk = b.close < bL
            const fvg = !o.reqFVG || (i >= 2 && b.high < bars[i - 2].low)
            const zTop = bH
            const zBot = o.sdEdge === 'Base Body' ? bBodyL : bL
            if (brk && fvg && zTop - zBot > o.minTick && zTop - zBot <= o.maxSDsize * atrV) {
              addZone(sdSupply, zTop, zBot, i - cnt, false, 'sd', 'Supply ' + (legUp ? 'RBD' : 'DBD'), o.maxSD, i)
            }
          }
        }
      }
    }
  }

  return { zones, structure, atr }
}
