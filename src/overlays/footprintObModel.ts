/**
 * Footprint order blocks — zones read from one footprint candle's volume at price.
 *
 *   POC  the candle's highest-volume row.
 *   HVA  high-volume area: a run of at least `hvaRows` neighbouring rows that includes the POC, each with at least
 *        `hvaPct` of the POC's volume (the POC's own row counts).
 *   LVA  low-volume area: a run of at least `lvaRows` neighbouring rows, each with at most `lvaPct` of the POC's volume.
 *   Side the way the candle closed away from its POC: close above the POC row = bullish (demand) block, below =
 *        bearish (supply) block. A close inside the POC row gives no block.
 *   Naked POC  no later candle has traded the POC row yet.
 *
 *   Type 1  naked POC + HVA. Zone = the HVA rows.
 *   Type 2  the close is at least `farRows` rows (boxes) away from the POC, POC naked; HVA optional (the zone takes it
 *           in when there is one). Zone = the POC row, or the HVA.
 *   Type 3  POC not naked: price is expected to come back and test it. An LVA lies between the POC and the close
 *           (thin volume on the side the candle moved to, "against" the POC) + HVA. Zone = the HVA.
 *
 * Life of a block, judged on the candles after it:
 *   Type 1 / 2  active while the POC stays naked; the first candle that trades the POC row tests (mitigates) it.
 *   Type 3      waits for that test: the first touch of the POC row is its entry ("tested"), and it stays valid until
 *               a candle closes beyond the zone's far edge.
 *   Any type    broken when a candle closes beyond the zone's far edge (below a bullish zone, above a bearish one).
 *
 * Pure: no drawing, no clock. Prices in the same units as the rows (row = floor(price / rowSize)).
 */
import type { FpBar } from './footprintSignalsModel'

export type FpObType = 1 | 2 | 3

export interface FpObOptions {
  type1: boolean
  type2: boolean
  type3: boolean
  /** HVA row: at least this share of the POC's volume. */
  hvaPct: number
  /** HVA: at least this many neighbouring rows, POC included. */
  hvaRows: number
  /** LVA row: at most this share of the POC's volume. */
  lvaPct: number
  lvaRows: number
  /** Type 2: the close at least this many rows (boxes) from the POC. */
  farRows: number
}

export const FP_OB_DEFAULTS: FpObOptions = {
  type1: true,
  type2: true,
  type3: true,
  hvaPct: 0.6,
  hvaRows: 3,
  lvaPct: 0.25,
  lvaRows: 2,
  farRows: 5,
}

export type FpObState = 'active' | 'tested' | 'broken'

export interface FpOrderBlock {
  /** Every type the candle qualifies for, lowest first (a candle can be Type 1 and Type 2 at once). */
  types: FpObType[]
  side: 1 | -1
  /** Index and open time of the footprint candle. */
  index: number
  time: number
  /** Zone, in price. */
  top: number
  bottom: number
  /** POC row's price range. */
  pocLo: number
  pocHi: number
  hva: [number, number] | null
  lva: [number, number] | null
  /** Rows between the POC and the close. */
  distRows: number
  state: FpObState
  /** Index of the candle that first traded the POC row (null = still naked). */
  testIndex: number | null
  /** Index of the candle that closed beyond the zone (null = not broken). */
  breakIndex: number | null
}

interface Shape {
  pocRow: number
  pocVol: number
  hva: [number, number] | null
  /** LVA runs as [loRow, hiRow]. */
  lvas: [number, number][]
}

/** POC, the HVA around it and every LVA of one candle's rows. */
export function footprintShape(rows: Map<number, [number, number]>, o: Pick<FpObOptions, 'hvaPct' | 'hvaRows' | 'lvaPct' | 'lvaRows'>): Shape | null {
  if (!rows.size) return null
  let lo = Infinity, hi = -Infinity, pocRow = 0, pocVol = -1
  for (const [r, [b, s]] of rows) {
    lo = Math.min(lo, r)
    hi = Math.max(hi, r)
    if (b + s > pocVol) {
      pocVol = b + s
      pocRow = r
    }
  }
  if (!(pocVol > 0)) return null
  const vol = (r: number): number => {
    const v = rows.get(r)
    return v ? v[0] + v[1] : 0
  }
  // HVA: grow from the POC while neighbours stay heavy
  let a = pocRow, b = pocRow
  while (a - 1 >= lo && vol(a - 1) >= o.hvaPct * pocVol) a--
  while (b + 1 <= hi && vol(b + 1) >= o.hvaPct * pocVol) b++
  const hva: [number, number] | null = b - a + 1 >= o.hvaRows ? [a, b] : null
  // LVAs: runs of thin rows inside the candle's range (rows with no trades count as thin)
  const lvas: [number, number][] = []
  let start: number | null = null
  for (let r = lo; r <= hi + 1; r++) {
    const thin = r <= hi && vol(r) <= o.lvaPct * pocVol
    if (thin && start === null) start = r
    if (!thin && start !== null) {
      if (r - start >= o.lvaRows) lvas.push([start, r - 1])
      start = null
    }
  }
  return { pocRow, pocVol, hva, lvas }
}

/** Order blocks of every candle in `bars` (closed, in time order), with their state as of the last bar. */
export function computeFootprintObs(bars: FpBar[], rowSize: number, opts: Partial<FpObOptions> = {}): FpOrderBlock[] {
  const o = { ...FP_OB_DEFAULTS, ...opts }
  if (!(rowSize > 0)) return []
  const out: FpOrderBlock[] = []
  for (let i = 0; i < bars.length; i++) {
    const k = bars[i]
    const sh = footprintShape(k.rows, o)
    if (!sh) continue
    const closeRow = Math.floor(k.close / rowSize)
    if (closeRow === sh.pocRow) continue
    const side: 1 | -1 = closeRow > sh.pocRow ? 1 : -1
    const distRows = Math.abs(closeRow - sh.pocRow)
    const pocLo = sh.pocRow * rowSize
    const pocHi = pocLo + rowSize
    // the first later candle to trade the POC row
    let testIndex: number | null = null
    for (let j = i + 1; j < bars.length; j++) {
      if (bars[j].low < pocHi && bars[j].high >= pocLo) {
        testIndex = j
        break
      }
    }
    // an LVA between the HVA (or POC) and the close: thin volume on the side the candle moved to
    const inner = sh.hva ? (side > 0 ? sh.hva[1] : sh.hva[0]) : sh.pocRow
    const lva = sh.lvas.find(([a, b]) => (side > 0 ? a > inner && b <= closeRow : b < inner && a >= closeRow)) ?? null
    const types: FpObType[] = []
    if (o.type1 && sh.hva) types.push(1)
    if (o.type2 && distRows >= o.farRows) types.push(2)
    if (o.type3 && sh.hva && lva) types.push(3)
    if (!types.length) continue
    const zLo = sh.hva ? sh.hva[0] * rowSize : pocLo
    const zHi = sh.hva ? (sh.hva[1] + 1) * rowSize : pocHi
    // broken: a later close beyond the zone's far edge
    let breakIndex: number | null = null
    for (let j = i + 1; j < bars.length; j++) {
      if (side > 0 ? bars[j].close < zLo : bars[j].close > zHi) {
        breakIndex = j
        break
      }
    }
    const state: FpObState = breakIndex !== null ? 'broken' : testIndex !== null ? 'tested' : 'active'
    out.push({
      types,
      side,
      index: i,
      time: k.time,
      top: zHi,
      bottom: zLo,
      pocLo,
      pocHi,
      hva: sh.hva ? [sh.hva[0] * rowSize, (sh.hva[1] + 1) * rowSize] : null,
      lva: lva ? [lva[0] * rowSize, (lva[1] + 1) * rowSize] : null,
      distRows,
      state,
      testIndex,
      breakIndex,
    })
  }
  return out
}
