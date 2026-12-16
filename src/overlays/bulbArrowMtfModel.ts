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
// RZ + arrow setup (Telegram): an RSI-SMA arrow the same way as a Reversal Zone label, on that timeframe, on the
// label's candle or within the 3 candles after it (the label sits on the zone's extreme so far, as on the chart). Exit on the first opposite bulb on any watched timeframe after entry,
// or on the stop (lowest low / highest high from the RZ candle to the arrow candle).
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
  /** Candles after the RZ candle in which the arrow may come (the RZ candle itself also counts). */
  window: number
}

export const RZ_ARROW_DEFAULTS: RzArrowOptions = { arrowRsiLen: 14, arrowSmaLen: 14, window: 3 }

export interface RzArrowTrade {
  tf: string
  /** 1 buy (bottom RZ + green up arrow), -1 sell (top RZ + red down arrow). */
  side: 1 | -1
  /** Open time of the candle the RZ label sat on when the arrow came (the zone's extreme so far), and that price. */
  rzTime: number
  rzPrice: number
  /** Open time of the arrow candle; the entry is its close, at `entryT`. */
  arrowTime: number
  entryT: number
  entry: number
  stop: number
  /** Close time of the candle the trade ended on (null = still open). */
  exitT: number | null
  exit: number | null
  exitReason: 'bulb' | 'stop' | null
  /** Timeframe whose bulb closed the trade. */
  exitTf: string | null
  /** The bulb's price (its high for a top bulb, low for a bottom one). */
  exitBulb: number | null
}

/** Pine ta.crossover / ta.crossunder of RSI over its SMA: 1 up arrow, -1 down arrow, 0 none. */
export function rsiSmaArrows(bars: MtfBar[], len: number, smaLen: number): Int8Array {
  const r = rsiSeries(
    bars.map((b) => b.close),
    len,
  )
  const s = new Float64Array(bars.length).fill(NaN)
  for (let i = 0; i < r.length; i++) {
    if (i < smaLen - 1) continue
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

/**
 * Every RZ + arrow trade on the given timeframes, from closed candles. `fine` = the smallest timeframe's closed
 * candles, used to see when the stop was hit. A bulb "forms" on the candle where that timeframe's bulb phase starts
 * (as the chart draws a new bulb), and counts for the exit when that candle closes after the entry.
 */
export function rzArrowTrades(tfs: RzTf[], fine: MtfBar[], fineMs: number, opts: Partial<MtfOptions & RzArrowOptions> = {}): RzArrowTrade[] {
  const o = { ...MTF_DEFAULTS, ...RZ_ARROW_DEFAULTS, ...opts }
  // new bulbs on every timeframe: [close time, 1 top (red) / 2 bottom (green), tf, price]
  const bulbs: { t: number; st: number; tf: string; price: number }[] = []
  for (const tf of tfs) {
    const sw = fSwing(tf.bars, tf.tfMs, o.bulbRsiLen, o.obLevel, o.osLevel)
    for (let i = 0; i < sw.length; i++) {
      const st = sw[i].st
      if (st && st !== (i ? sw[i - 1].st : 0)) bulbs.push({ t: tf.bars[i].time + tf.tfMs, st, tf: tf.name, price: st === 1 ? sw[i].hh : sw[i].ll })
    }
  }
  bulbs.sort((a, b) => a.t - b.t)

  const trades: RzArrowTrade[] = []
  for (const tf of tfs) {
    const bars = tf.bars
    const rz = fSwing(bars, tf.tfMs, o.rzRsiLen, o.obLevel, o.osLevel)
    const arrows = rsiSmaArrows(bars, o.arrowRsiLen, o.arrowSmaLen)
    const half = Math.trunc(tf.tfMs / 2)
    const at = new Map(bars.map((b, i) => [b.time, i]))
    let traded = -1 // phase (index of its first candle) that already gave a trade
    let phase = -1
    for (let k = 0; k < bars.length; k++) {
      const st = rz[k].st
      if (!st) continue
      if (st !== (k ? rz[k - 1].st : 0)) phase = k // a new RZ label appears
      if (traded === phase) continue // one trade per RZ label
      const side: 1 | -1 = st === 2 ? 1 : -1
      if (arrows[k] !== side) continue
      // the label sits on the candle of the zone's extreme so far (it moves while price extends the zone)
      const j = at.get((side === 1 ? rz[k].llT : rz[k].hhT) - half)
      if (j === undefined || k - j > o.window) continue
      let stop = side === 1 ? Infinity : -Infinity
      for (let m = j; m <= k; m++) stop = side === 1 ? Math.min(stop, bars[m].low) : Math.max(stop, bars[m].high)
      const entryT = bars[k].time + tf.tfMs
      const tr: RzArrowTrade = {
        tf: tf.name,
        side,
        rzTime: bars[j].time,
        rzPrice: side === 1 ? rz[k].ll : rz[k].hh,
        arrowTime: bars[k].time,
        entryT,
        entry: bars[k].close,
        stop,
        exitT: null,
        exit: null,
        exitReason: null,
        exitTf: null,
        exitBulb: null,
      }
      // stop: first fine candle after entry that trades through it
      let stopT = Infinity
      for (const c of fine) {
        if (c.time < entryT) continue
        if (side === 1 ? c.low <= stop : c.high >= stop) {
          stopT = c.time + fineMs
          break
        }
      }
      const want = side === 1 ? 1 : 2 // buy exits on a red (top) bulb, sell on a green (bottom) one
      const bulb = bulbs.find((b) => b.st === want && b.t > entryT)
      if (stopT !== Infinity && (!bulb || stopT <= bulb.t)) {
        tr.exitT = stopT
        tr.exit = stop
        tr.exitReason = 'stop'
      } else if (bulb) {
        const fc = fine.find((c) => c.time + fineMs === bulb.t)
        tr.exitT = bulb.t
        tr.exit = fc ? fc.close : NaN
        tr.exitReason = 'bulb'
        tr.exitTf = bulb.tf
        tr.exitBulb = bulb.price
      }
      trades.push(tr)
      traded = phase
    }
  }
  return trades.sort((a, b) => a.entryT - b.entryT)
}
