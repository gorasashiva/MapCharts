// "Bulb and arrow MTF" — port of `bulb udpated.pine` (Pine v6). Pure math, no drawing
// (view: examples/basic/bulbArrowMtf.ts).
//
// Each top-down timeframe (4H / 3H / 2H / 1H by default) is analysed on ITS OWN candles (the view fetches
// them from the data feed, like request.security), then drawn on any chart timeframe equal or lower:
//   f_swing   RSI ≥ overbought starts a "top" phase; the phase high (and its HTF bar mid-time) trails until
//             the next oversold. RSI ≤ oversold starts a "bottom" phase; its low trails. Run twice per
//             timeframe: bulb (RSI 7) and Reversal Zone (RSI 15).
//   request.security, lookahead off (default): a chart bar sees the last HTF bar that has CLOSED by the
//             chart bar's close; the live chart bar sees the still-forming HTF bar (trails it).
//   "Confirmed HTF bars only": a chart bar sees the last HTF bar closed before it opened (security [1] +
//             lookahead on), so nothing repaints.
//   f_track / f_side, per chart bar: a level is created when a phase starts, trails the phase extreme while
//             it lasts, and is "broken" once a chart candle closes (or wicks) through it; up to `maxLevels`
//             per side, per timeframe, per type. Reversal Zone levels get a leg to the previous opposite one.

export interface MtfBar {
  time: number
  open: number
  high: number
  low: number
  close: number
}

export interface MtfSlot {
  /** Label like '4H'. */
  name: string
  /** Timeframe length (ms). */
  tfMs: number
  /** The timeframe's own candles, oldest first; the last one may still be forming. */
  bars: MtfBar[]
  /** Timeframe ≥ chart timeframe (else the slot is skipped, shown as n/a). */
  ok: boolean
  bulb: boolean
  rz: boolean
  /** Line width (Pine: 3, 2, 2, 1). */
  width: number
}

export interface MtfOptions {
  bulbRsiLen: number
  rzRsiLen: number
  obLevel: number
  osLevel: number
  confirmedOnly: boolean
  maxLevels: number
  /** true = broken by a close beyond the level, false = by a wick. */
  brkClose: boolean
}

export const MTF_DEFAULTS: MtfOptions = {
  bulbRsiLen: 7,
  rzRsiLen: 15,
  obLevel: 65,
  osLevel: 35,
  confirmedOnly: false,
  maxLevels: 5,
  brkClose: true,
}

export interface MtfLevel {
  slot: number
  tf: string
  isRZ: boolean
  isHigh: boolean
  price: number
  /** Time of the mark (HTF bar mid-time, clamped to the chart bars). */
  t: number
  /** Chart bar time at which a candle broke it; null while open. */
  brokenAt: number | null
  /** Reversal Zone leg to the previous opposite level (price / time), when there was one. */
  legP: number | null
  legT: number | null
  width: number
}

export interface MtfRow {
  name: string
  ok: boolean
  bulb: boolean
  rz: boolean
  /** Phase state at the last chart bar: 1 top (red), 2 bottom (green), 0 none. */
  bulbState: number
  rzState: number
  /** Bulb RSI on the timeframe. */
  rsi: number
}

export interface MtfResult {
  levels: MtfLevel[]
  rows: MtfRow[]
}

/** One HTF bar's f_swing output. */
export interface MtfSwing {
  st: number
  hh: number
  hhT: number
  ll: number
  llT: number
  r: number
}

/** Pine ta.rsi (RMA seeded with the SMA of the first `len` changes). */
function rsiSeries(close: number[], len: number): Float64Array {
  const n = close.length
  const out = new Float64Array(n).fill(NaN)
  let up = 0
  let dn = 0
  for (let i = 1; i < n; i++) {
    const ch = close[i] - close[i - 1]
    const g = Math.max(ch, 0)
    const l = Math.max(-ch, 0)
    if (i <= len) {
      up += g
      dn += l
      if (i < len) continue
      up /= len
      dn /= len
    } else {
      up = (up * (len - 1) + g) / len
      dn = (dn * (len - 1) + l) / len
    }
    out[i] = dn === 0 ? 100 : up === 0 ? 0 : 100 - 100 / (1 + up / dn)
  }
  return out
}

/** Pine f_swing over a timeframe's own bars: the values each HTF bar ends with. */
export function fSwing(bars: MtfBar[], tfMs: number, len: number, ob: number, os: number): MtfSwing[] {
  const r = rsiSeries(
    bars.map((b) => b.close),
    len,
  )
  const out: MtfSwing[] = []
  let st = 0
  let hh = NaN
  let ll = NaN
  let hhT = NaN
  let llT = NaN
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i]
    const isOB = r[i] >= ob
    const isOS = r[i] <= os
    const tmid = b.time + Math.trunc(tfMs / 2) // time + (time_close - time) / 2
    if (isOB) {
      if (st !== 1) {
        hh = b.high
        hhT = tmid
      }
      st = 1
    }
    if (isOS) {
      if (st !== 2) {
        ll = b.low
        llT = tmid
      }
      st = 2
    }
    if (st === 1 && b.high >= hh) {
      hh = b.high
      hhT = tmid
    }
    if (st === 2 && b.low <= ll) {
      ll = b.low
      llT = tmid
    }
    out.push({ st, hh, hhT, ll, llT, r: r[i] })
  }
  return out
}

/** For each chart bar, the index of the HTF bar it sees (−1 = none yet). The last chart bar is live. */
export function securityIndex(chart: MtfBar[], chartMs: number, htf: MtfBar[], tfMs: number, confirmedOnly: boolean): Int32Array {
  const n = chart.length
  const out = new Int32Array(n).fill(-1)
  let k = -1 // last HTF bar closed by the reference time
  for (let i = 0; i < n; i++) {
    const ref = confirmedOnly ? chart[i].time : chart[i].time + chartMs
    while (k + 1 < htf.length && htf[k + 1].time + tfMs <= ref) k++
    out[i] = k
    if (!confirmedOnly && i === n - 1) {
      // the realtime bar follows the forming HTF bar that contains it
      let f = k
      while (f + 1 < htf.length && htf[f + 1].time <= chart[i].time) f++
      out[i] = f
    }
  }
  return out
}

interface Track {
  highs: MtfLevel[]
  lows: MtfLevel[]
  prev: number
}

export function computeBulbArrowMtf(chart: MtfBar[], chartMs: number, slots: MtfSlot[], opts: Partial<MtfOptions> = {}): MtfResult {
  const o = { ...MTF_DEFAULTS, ...opts }
  const n = chart.length
  const levels: MtfLevel[] = []
  const rows: MtfRow[] = []
  if (n === 0) return { levels, rows }
  const t0 = chart[0].time

  slots.forEach((slot, si) => {
    const bulbSw = fSwing(slot.bars, slot.tfMs, o.bulbRsiLen, o.obLevel, o.osLevel)
    const rzSw = fSwing(slot.bars, slot.tfMs, o.rzRsiLen, o.obLevel, o.osLevel)
    const idx = securityIndex(chart, chartMs, slot.bars, slot.tfMs, o.confirmedOnly)
    const tracks: Track[] = [
      { highs: [], lows: [], prev: 0 }, // bulb
      { highs: [], lows: [], prev: 0 }, // reversal zone
    ]
    const on = [slot.ok && slot.bulb, slot.ok && slot.rz]
    const series = [bulbSw, rzSw]

    for (let i = 0; i < n; i++) {
      const bar = chart[i]
      const k = idx[i]
      for (let type = 0; type < 2; type++) {
        const tr = tracks[type]
        const sw = k >= 0 ? series[type][k] : null
        const s = sw ? sw.st : 0 // nz(st)
        if (on[type]) {
          side(tr.highs, tr.lows, true, type === 1, s, tr.prev, sw ? sw.hh : NaN, sw ? sw.hhT : NaN, slot, si, bar, t0, o)
          side(tr.lows, tr.highs, false, type === 1, s, tr.prev, sw ? sw.ll : NaN, sw ? sw.llT : NaN, slot, si, bar, t0, o)
        }
        tr.prev = s
      }
    }
    for (const tr of tracks) levels.push(...tr.highs, ...tr.lows)
    const k = idx[n - 1]
    rows.push({
      name: slot.name,
      ok: slot.ok,
      bulb: slot.bulb,
      rz: slot.rz,
      bulbState: k >= 0 ? bulbSw[k].st : 0,
      rzState: k >= 0 ? rzSw[k].st : 0,
      rsi: k >= 0 ? bulbSw[k].r : NaN,
    })
  })
  return { levels, rows }
}

/** Pine f_side for one chart bar. */
function side(
  arr: MtfLevel[],
  opp: MtfLevel[],
  isHigh: boolean,
  isRZ: boolean,
  s: number,
  prev: number,
  px: number,
  tRaw: number,
  slot: MtfSlot,
  si: number,
  bar: MtfBar,
  t0: number,
  o: MtfOptions,
): void {
  const want = isHigh ? 1 : 2
  // 1) a new level when the phase starts, otherwise trail the extreme
  if (s === want && Number.isFinite(px)) {
    const tt = Math.max(Math.min(tRaw, bar.time), t0) // f_clampT
    if (prev !== want || arr.length === 0) {
      const last = opp.length ? opp[opp.length - 1] : null
      arr.push({ slot: si, tf: slot.name, isRZ, isHigh, price: px, t: tt, brokenAt: null, legP: isRZ && last ? last.price : null, legT: isRZ && last ? last.t : null, width: slot.width })
      if (arr.length > o.maxLevels) arr.shift()
    } else {
      const a = arr[arr.length - 1]
      a.price = px
      a.t = tt
    }
  }
  // 2) finished levels break once a candle closes (or wicks) through them
  const n = arr.length
  for (let i = 0; i < n; i++) {
    if (s === want && i === n - 1) continue
    const lv = arr[i]
    if (lv.brokenAt !== null) continue
    const brk = isHigh ? (o.brkClose ? bar.close > lv.price : bar.high > lv.price) : o.brkClose ? bar.close < lv.price : bar.low < lv.price
    if (brk) lv.brokenAt = bar.time
  }
}

/** Build `min`-minute candles (UTC-aligned) from finer ones — for timeframes the feed has no native candle for. */
export function aggregateMtf(bars: MtfBar[], min: number): MtfBar[] {
  const ms = min * 60_000
  const out: MtfBar[] = []
  for (const b of bars) {
    const t = Math.floor(b.time / ms) * ms
    const last = out[out.length - 1]
    if (last && last.time === t) {
      last.high = Math.max(last.high, b.high)
      last.low = Math.min(last.low, b.low)
      last.close = b.close
    } else out.push({ time: t, open: b.open, high: b.high, low: b.low, close: b.close })
  }
  return out
}

/**
 * Bring fetched HTF candles up to date with the chart's live candles: the forming HTF bar (and any newer
 * ones) are widened / extended with the chart candles that fall inside them. The input is not modified.
 */
export function mergeLive(htf: MtfBar[], chart: MtfBar[], tfMs: number): MtfBar[] {
  if (!htf.length || !chart.length) return htf
  const out = htf.slice()
  out[out.length - 1] = { ...out[out.length - 1] }
  const lastT = out[out.length - 1].time
  for (const c of chart) {
    const t = Math.floor(c.time / tfMs) * tfMs
    if (t < lastT) continue
    const last = out[out.length - 1]
    if (t === last.time) {
      last.high = Math.max(last.high, c.high)
      last.low = Math.min(last.low, c.low)
      last.close = c.close
    } else out.push({ time: t, open: c.open, high: c.high, low: c.low, close: c.close })
  }
  return out
}

// ---------------------------------------------------------------------------
// Top-down alignment at each base (1H) close — used by the Telegram alerts.
// ---------------------------------------------------------------------------

export interface MtfAlignSlot {
  name: string
  tfMs: number
  /** The timeframe's candles from the feed (a forming last one is ignored: it is rebuilt from the base candles). */
  bars: MtfBar[]
}

export interface MtfTfReading {
  tf: string
  /** 1 top (red) / 2 bottom (green) / 0 none. */
  state: number
  /** The phase extreme: the bulb / zone price. */
  price: number
  rsi: number
}

export interface MtfAlignment {
  /** Open time of the base candle whose close this reading is taken at. */
  time: number
  bulb: MtfTfReading[]
  rz: MtfTfReading[]
  /** 1 all tops, 2 all bottoms, 0 mixed — bulbs and reversal zones. */
  bulbAll: number
  rzAll: number
}

/**
 * What the top-down table shows right after base candle `i` closes: every timeframe's own closed candles plus its
 * still-forming candle built from the base candles so far (request.security, lookahead off, on the live bar).
 */
export function alignmentAt(base: MtfBar[], baseMs: number, slots: MtfAlignSlot[], i: number, opts: Partial<MtfOptions> = {}): MtfAlignment {
  const o = { ...MTF_DEFAULTS, ...opts }
  const closeT = base[i].time + baseMs
  const bulb: MtfTfReading[] = []
  const rz: MtfTfReading[] = []
  for (const s of slots) {
    let bars: MtfBar[]
    if (s.tfMs <= baseMs) bars = base.slice(0, i + 1)
    else {
      const bucket = Math.floor(base[i].time / s.tfMs) * s.tfMs
      bars = s.bars.filter((b) => b.time + s.tfMs <= closeT && b.time < bucket)
      let part: MtfBar | null = null
      for (let k = i; k >= 0 && base[k].time >= bucket; k--) {
        const b = base[k]
        if (!part) part = { time: bucket, open: b.open, high: b.high, low: b.low, close: b.close }
        else {
          part.open = b.open
          part.high = Math.max(part.high, b.high)
          part.low = Math.min(part.low, b.low)
        }
      }
      if (part) bars.push(part)
    }
    for (const [len, out] of [
      [o.bulbRsiLen, bulb],
      [o.rzRsiLen, rz],
    ] as [number, MtfTfReading[]][]) {
      const sw = fSwing(bars, s.tfMs, len, o.obLevel, o.osLevel)
      const last = sw[sw.length - 1]
      out.push({ tf: s.name, state: last ? last.st : 0, price: last ? (last.st === 1 ? last.hh : last.ll) : NaN, rsi: last ? last.r : NaN })
    }
  }
  const all = (rs: MtfTfReading[]): number => (rs.length && rs[0].state !== 0 && rs.every((r) => r.state === rs[0].state) ? rs[0].state : 0)
  return { time: base[i].time, bulb, rz, bulbAll: all(bulb), rzAll: all(rz) }
}

/**
 * The timeframe's candles as they were when the chart's last candle closed — never later. Live, the feed's forming
 * candle is kept and widened with the chart's ticks. In bar replay the feed holds candles past the replay cursor,
 * so only candles closed by the cursor are kept and the forming one is rebuilt from the chart's own candles.
 */
export function htfUpTo(htf: MtfBar[], chart: MtfBar[], chartMs: number, tfMs: number, replay: boolean): MtfBar[] {
  if (!chart.length) return []
  const last = chart[chart.length - 1]
  if (!replay) return mergeLive(htf.filter((b) => b.time <= last.time), chart, tfMs)
  const closed = htf.filter((b) => b.time + tfMs <= last.time + chartMs)
  if (!closed.length) return aggregateMtf(chart, tfMs / 60_000)
  return mergeLive(closed, chart, tfMs)
}

// ---------------------------------------------------------------------------
// Higher-timeframe RZ + lower-timeframe arrow (Telegram): a Reversal Zone label on 4H / 3H (read as the live chart
// shows it, forming candle included) and an RSI-SMA arrow the same way on 30m or 1H: the arrow on the label's candle
// or within the next 3, or the arrow first and the label within the next 3 with no opposite arrow in between.
// Stop: the swing beyond the zone (the RZ low for a buy, high for a sell, or lower / higher if price went past it
// before the arrow). Exit: the first opposite bulb on the exit timeframes after the entry, or the stop.
// ---------------------------------------------------------------------------

export interface RzTf {
  name: string
  tfMs: number
  /** Closed candles only, oldest first. */
  bars: MtfBar[]
}

export interface RzArrowOptions {
  /** RSI-SMA cross arrows (Pine "RSI Length" / "RSI SMA Length"). */
  arrowRsiLen: number
  arrowSmaLen: number
  /** Arrow-timeframe candles after the one that closes with the label in which the arrow may come. */
  window: number
  /** After a bulb exit, a zone may trade again once its label has moved (a new extreme after the exit). Off = one
   *  trade per zone unless it was stopped out. Replayed on XAUT Oct–Dec 2026 it added losing trades, so it is opt-in. */
  rearmOnLabelMove: boolean
}

export const RZ_ARROW_DEFAULTS: RzArrowOptions = { arrowRsiLen: 14, arrowSmaLen: 14, window: 3, rearmOnLabelMove: false }

export interface RzArrowTrade {
  /** Arrow timeframe (30m / 1H): each is its own alert stream. */
  tf: string
  /** 1 buy (bottom RZ + green up arrow), -1 sell (top RZ + red down arrow). */
  side: 1 | -1
  /** Higher timeframes whose RZ label the arrow lined up with, e.g. ['4H', '3H']. */
  rzTfs: string[]
  /** The RZ price(s) at the arrow (the label's low for a buy, high for a sell), in `rzTfs` order. */
  rzPrices: number[]
  /** Close time of the arrow-timeframe candle the label sits on (the earliest of the matched labels). */
  rzT: number
  /** Open time of the arrow candle; the entry is its close, at `entryT`. */
  arrowTime: number
  /**
   * Arrow candles after the label's candle (0 = the arrow is on the candle the label sits on); negative = the arrow
   * came first, that many candles before the label, with no opposite arrow in between.
   */
  after: number
  entryT: number
  entry: number
  stop: number
  /** Close time of the candle the trade ended on (null = still open). */
  exitT: number | null
  exit: number | null
  exitReason: 'bulb' | 'stop' | null
  /** Timeframe whose bulb closed the trade. */
  exitTf: string | null
  /** A new trade on a zone whose previous trade was stopped out (the condition held again after the stop). */
  reentry: boolean
}

/** Pine ta.crossover / ta.crossunder of RSI over its SMA: 1 up arrow, -1 down arrow, 0 none. */
export function rsiSmaArrows(bars: MtfBar[], len: number, smaLen: number): Int8Array {
  const r = rsiSeries(
    bars.map((b) => b.close),
    len,
  )
  const s = new Float64Array(bars.length).fill(NaN)
  for (let i = smaLen - 1; i < r.length; i++) {
    let sum = 0
    let ok = true
    for (let j = i - smaLen + 1; j <= i; j++) {
      if (Number.isNaN(r[j])) {
        ok = false
        break
      }
      sum += r[j]
    }
    if (ok) s[i] = sum / smaLen
  }
  const out = new Int8Array(bars.length)
  for (let i = 1; i < bars.length; i++) {
    if ([r[i], s[i], r[i - 1], s[i - 1]].some(Number.isNaN)) continue
    if (r[i] > s[i] && r[i - 1] <= s[i - 1]) out[i] = 1
    else if (r[i] < s[i] && r[i - 1] >= s[i - 1]) out[i] = -1
  }
  return out
}

/** One higher-timeframe RZ as the chart shows it at a fine (30m) candle close. */
export interface RzState {
  /** The fine candle's close time. */
  t: number
  /** 1 top (red), 2 bottom (green), 0 none. */
  st: number
  /** Open time of the zone's first higher-timeframe candle (identifies the zone). */
  phase: number
  price: number
  /** Fine close at which the label was last placed or moved (a new zone, or a new extreme). */
  labelT: number
}

/**
 * The RZ of `htf` at every close of `fine`, as the live chart has it then: the closed higher-timeframe candles plus
 * the forming one, built from the fine candles of its bucket so far (lookahead off). So a label can appear, and an
 * arrow line up with it, on a 30m / 1H candle inside a 4H / 3H candle that has not closed yet.
 */
export function rzSnapshots(htf: RzTf, fine: RzTf, o: MtfOptions): RzState[] {
  // RSI (Pine RMA, as rsiSeries) and f_swing carried forward one candle at a time, so the forming candle is one step
  // from the last closed candle's state instead of a recomputation of the whole history at every fine close.
  interface S {
    up: number
    dn: number
    st: number
    hh: number
    ll: number
    phase: number
  }
  const len = o.rzRsiLen
  const step = (prev: S, i: number, b: MtfBar, prevClose: number): S => {
    let up = prev.up
    let dn = prev.dn
    let r = NaN
    if (i >= 1) {
      const ch = b.close - prevClose
      const g = Math.max(ch, 0)
      const l = Math.max(-ch, 0)
      if (i <= len) {
        up += g
        dn += l
        if (i === len) {
          up /= len
          dn /= len
        }
      } else {
        up = (up * (len - 1) + g) / len
        dn = (dn * (len - 1) + l) / len
      }
      if (i >= len) r = dn === 0 ? 100 : up === 0 ? 0 : 100 - 100 / (1 + up / dn)
    }
    let { st, hh, ll } = prev
    const was = st
    if (r >= o.obLevel) {
      if (st !== 1) hh = b.high
      st = 1
    }
    if (r <= o.osLevel) {
      if (st !== 2) ll = b.low
      st = 2
    }
    if (st === 1 && b.high >= hh) hh = b.high
    if (st === 2 && b.low <= ll) ll = b.low
    return { up, dn, st, hh, ll, phase: st && st !== was ? b.time : prev.phase }
  }
  const init: S = { up: 0, dn: 0, st: 0, hh: NaN, ll: NaN, phase: NaN }
  const hb = htf.bars
  const closed: S[] = []
  for (let i = 0; i < hb.length; i++) closed.push(step(i ? closed[i - 1] : init, i, hb[i], i ? hb[i - 1].close : NaN))

  const out: RzState[] = []
  let p = -1 // last higher-timeframe candle closed by the fine close
  let agg: MtfBar | null = null // the forming higher-timeframe candle, from the fine candles of its bucket so far
  let prev: RzState | null = null
  for (let i = 0; i < fine.bars.length; i++) {
    const c = fine.bars[i]
    const t = c.time + fine.tfMs
    while (p + 1 < hb.length && hb[p + 1].time + htf.tfMs <= t) p++
    const bucket = Math.floor(c.time / htf.tfMs) * htf.tfMs
    if (!agg || agg.time !== bucket) agg = { time: bucket, open: c.open, high: c.high, low: c.low, close: c.close }
    else agg = { time: bucket, open: agg.open, high: Math.max(agg.high, c.high), low: Math.min(agg.low, c.low), close: c.close }
    let sw: S = p >= 0 ? closed[p] : init
    if (bucket + htf.tfMs > t && (p < 0 || hb[p].time < bucket)) sw = step(sw, p + 1, agg, p >= 0 ? hb[p].close : NaN)
    const st = sw.st
    const phase = st ? sw.phase : NaN
    const price = st === 1 ? sw.hh : st === 2 ? sw.ll : NaN
    let labelT: number = prev ? prev.labelT : NaN
    if (st && (!prev || prev.st !== st || prev.phase !== phase)) labelT = t
    else if (st && prev && price !== prev.price) labelT = t
    prev = { t, st, phase, price, labelT }
    out.push(prev)
  }
  return out
}

/** New bulbs (the candle where a bulb phase starts, as the chart draws a new bulb), by close time. */
function newBulbs(tfs: RzTf[], o: MtfOptions): { t: number; st: number; tf: string }[] {
  const out: { t: number; st: number; tf: string }[] = []
  for (const tf of tfs) {
    const sw = fSwing(tf.bars, tf.tfMs, o.bulbRsiLen, o.obLevel, o.osLevel)
    for (let i = 0; i < sw.length; i++) if (sw[i].st && sw[i].st !== (i ? sw[i - 1].st : 0)) out.push({ t: tf.bars[i].time + tf.tfMs, st: sw[i].st, tf: tf.name })
  }
  return out.sort((a, b) => a.t - b.t)
}

/**
 * Every higher-timeframe RZ + arrow trade. `htfs` = the RZ timeframes (4H, 3H), `arrowTfs` = the arrow timeframes
 * (30m, 1H, each its own trades), `exitTfs` = the bulb timeframes that close a trade, `fine` = the smallest closed
 * candles (30m): the zones are read at each of its closes, and the stop is checked on it. Arrow / exit candles closed.
 * Either order counts: label then arrow (same candle or the next `window`), or arrow then label (label within the
 * next `window` candles, no opposite arrow in between). Entry at the close of the candle that completes the pair.
 * One trade at a time per zone and arrow timeframe; after a stop-out the zone may give a new trade from the candle
 * that hit the stop on (re-entry), after an exit on a bulb it may not.
 */
export function rzArrowTrades(
  htfs: RzTf[],
  arrowTfs: RzTf[],
  exitTfs: RzTf[],
  fine: RzTf,
  opts: Partial<MtfOptions & RzArrowOptions> = {},
  /** Reuse zone snapshots across calls with the same `fine` candles (research sweeps). */
  cache?: Map<RzTf, RzState[]>,
): RzArrowTrade[] {
  const o = { ...MTF_DEFAULTS, ...RZ_ARROW_DEFAULTS, ...opts }
  const zones = htfs.map((h) => {
    let snaps = cache?.get(h)
    if (!snaps) {
      snaps = rzSnapshots(h, fine, o)
      cache?.set(h, snaps)
    }
    return { name: h.name, at: new Map(snaps.map((x) => [x.t, x])) }
  })
  const bulbs = newBulbs(exitTfs, o)
  const trades: RzArrowTrade[] = []
  for (const atf of arrowTfs) {
    const bars = atf.bars
    const arrows = rsiSmaArrows(bars, o.arrowRsiLen, o.arrowSmaLen)
    // `${htf}|${phase}` zones that gave a trade on this arrow timeframe → close time from which the zone may give
    // another one: after a stop-out, from the candle that hit the stop on (re-entry); otherwise never
    const busy = new Map<string, { from: number; freshLabel: boolean }>()
    for (let k = 0; k < bars.length; k++) {
      const ck = bars[k].time + atf.tfMs
      // each zone as the chart shows it at this arrow candle's close
      const now = zones.map((z) => z.at.get(ck) ?? null)
      for (const side of [1, -1] as const) {
        const want = side === 1 ? 2 : 1 // buy needs a bottom (green) zone, sell a top (red) one
        const hit: { zi: number; s: RzState; arrow: number }[] = []
        zones.forEach((z, zi) => {
          const s = now[zi]
          // a zone that traded is busy until its exit; after a bulb exit it re-arms only once its label has moved (a new
          // extreme after the exit), after a stop-out from the stop candle on
          if (!s || s.st !== want) return
          const b = busy.get(`${z.name}|${s.phase}`)
          if (b && (ck < b.from || (b.freshLabel && (!o.rearmOnLabelMove || s.labelT <= b.from)))) return
          // arrow candles from the one the label sits on (the one containing the close that placed it) to this one
          const n = Math.round((ck - Math.ceil(s.labelT / atf.tfMs) * atf.tfMs) / atf.tfMs)
          if (arrows[k] === side) {
            // label first (or on the same candle), arrow now
            if (n >= 0 && n <= o.window) hit.push({ zi, s, arrow: k })
          } else if (n === 0 && arrows[k] !== -side) {
            // arrow first, label now: a same-way arrow within the last `window` candles, no opposite arrow since
            for (let m = k - 1; m >= Math.max(0, k - o.window); m--) {
              if (arrows[m] === -side) break
              if (arrows[m] === side) {
                hit.push({ zi, s, arrow: m })
                break
              }
            }
          }
        })
        if (!hit.length) continue
        const ai = Math.max(...hit.map((h) => h.arrow))
        const rzT = Math.ceil(Math.min(...hit.map((h) => h.s.labelT)) / atf.tfMs) * atf.tfMs // close of the label's arrow candle
        // the swing: the zone's extreme, or beyond it if price went further on the arrow timeframe since the label
        let stop = side === 1 ? Math.min(...hit.map((h) => h.s.price)) : Math.max(...hit.map((h) => h.s.price))
        for (let m = k; m >= 0 && bars[m].time + atf.tfMs >= rzT; m--) stop = side === 1 ? Math.min(stop, bars[m].low) : Math.max(stop, bars[m].high)
        const entry = bars[k].close
        if (side === 1 ? entry <= stop : entry >= stop) continue
        const tr: RzArrowTrade = {
          tf: atf.name,
          side,
          rzTfs: hit.map((h) => zones[h.zi].name),
          rzPrices: hit.map((h) => h.s.price),
          rzT,
          arrowTime: bars[ai].time,
          after: ai === k ? Math.round((ck - rzT) / atf.tfMs) : ai - k,
          entryT: ck,
          entry,
          stop,
          exitT: null,
          exit: null,
          exitReason: null,
          exitTf: null,
          reentry: hit.some((h) => busy.has(`${zones[h.zi].name}|${h.s.phase}`)),
        }
        let stopT = Infinity
        let lo = 0
        let hi = fine.bars.length
        while (lo < hi) {
          const mid = (lo + hi) >> 1
          if (fine.bars[mid].time < ck) lo = mid + 1
          else hi = mid
        }
        for (let fi = lo; fi < fine.bars.length; fi++) {
          const c = fine.bars[fi]
          if (side === 1 ? c.low <= stop : c.high >= stop) {
            stopT = c.time + fine.tfMs
            break
          }
        }
        const bulb = bulbs.find((b) => b.st === (side === 1 ? 1 : 2) && b.t > ck) // buy exits on a red (top) bulb, sell on a green one
        if (stopT !== Infinity && (!bulb || stopT <= bulb.t)) {
          tr.exitT = stopT
          tr.exit = stop
          tr.exitReason = 'stop'
        } else if (bulb) {
          const fc = fine.bars.find((c) => c.time + fine.tfMs === bulb.t)
          tr.exitT = bulb.t
          tr.exit = fc ? fc.close : NaN
          tr.exitReason = 'bulb'
          tr.exitTf = bulb.tf
        }
        const block = tr.exitT === null ? { from: Infinity, freshLabel: false } : { from: tr.exitT, freshLabel: tr.exitReason !== 'stop' }
        for (const h of hit) busy.set(`${zones[h.zi].name}|${h.s.phase}`, block)
        trades.push(tr)
      }
    }
  }
  return trades.sort((a, b) => a.entryT - b.entryT || a.tf.localeCompare(b.tf))
}
