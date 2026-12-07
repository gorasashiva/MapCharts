// Eagle Scalping System V4.01 (MT4 replica) — chart port of `2.txt`, shown on the chart as "Eagle Scalping V2".
//
// Algorithm, as in the MT4 indicator:
//  1. Mode → window LEN (24/60/100/300/500) and minimum gap GAP (5/8/12/20/30 bars).
//  2. Candidate: a SELL candidate is the bar whose high is the highest of a centred window of ±HALF bars (the
//     newer side is clipped at the last closed bar; ties go to the newest bar). BUY is the same with lows.
//  3. Higher-timeframe filter (optional): the HTF bar holding the candidate must also be the extreme of ±HALF HTF
//     bars, on the next period and on the second-next period.
//  4. A candidate is stored only if it is the opposite direction to the last stored signal and at least GAP chart
//     bars after it. Stored signals never move.
//  5. Arrow = high + offset (sell) / low − offset (buy), offset = max(3% of ATR, 4 ticks).
//  6. Levels for the latest signal: entry = close of the signal bar, stop = extreme ∓ ATR × risk multiplier,
//     targets 1R..5R.
//  7. Dashboard: the latest signal on M1…D1 and a confluence verdict.
//
// Differences from the MT4 / Pine build, all because the chart only has its own candles:
//  - Higher timeframes are rebuilt from the chart candles (eagleTf.ts). The dashboard cannot show periods shorter
//    than the chart, so those rows read N/A.
//  - "MT4 live, bar-by-bar" replays only the newest 1500 closed bars, to keep the replay responsive.
//  - The arrow offset is not rounded to the instrument's tick size; a tick estimate is used as its floor.

import type { Candle } from '../core/types'
import {
  aggregate,
  bucketOfMinutes,
  bucketStart,
  minuteCode,
  nextHigher1,
  nextHigher2,
  pushBar,
  trueRange,
  type Bars,
  type Bucket,
} from './eagleTf'

export const EAGLE_V2_MODE_NAMES = ['AGGRESSIVE MODE', 'SCALPING MODE', 'DAY TRADE MODE', 'SWING MODE', 'LAZY MODE'] as const
const MODE_LEN = [24, 60, 100, 300, 500]
const MODE_GAP = [5, 8, 12, 20, 30]
/** Replay cap for the bar-by-bar history mode (the full script replays every bar in the input range). */
const LIVE_REPLAY_BARS = 1500
const DASH_MINUTES = [1, 5, 15, 30, 60, 240, 1440]
const DASH_NAMES = ['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1']

export interface EagleV2Options {
  /** Index into EAGLE_V2_MODE_NAMES: 0 Aggressive … 4 Lazy. */
  mode: number
  useHtf: boolean
  /** MT4 bar-by-bar replay instead of the on-load centred evaluation. */
  liveHistory: boolean
  /** Input "Show Bars": how much history the on-load evaluation covers. */
  showBars: number
  /** ATR length for the level risk. */
  riskLength: number
  riskMultiplier: number
  /** Arrows exactly on the high / low. */
  zeroOffset: boolean
  intervalMs: number
  /** Price step used as the arrow offset floor. 0 = estimate from the last close. */
  tick: number
}

export const EAGLE_V2_DEFAULTS: Omit<EagleV2Options, 'intervalMs'> = {
  mode: 0,
  useHtf: true,
  liveHistory: false,
  showBars: 5000,
  riskLength: 14,
  riskMultiplier: 3,
  zeroOffset: false,
  tick: 0,
}

export interface EagleV2Arrow {
  index: number
  time: number
  dir: 1 | -1
  /** Arrow tip price. */
  price: number
}

export interface EagleV2Levels {
  index: number
  dir: 1 | -1
  entry: number
  stop: number
  /** 1R..5R. */
  targets: number[]
}

export interface EagleV2DashRow {
  name: string
  minutes: number
  /** 1 buy, -1 sell, 0 none. */
  value: 1 | -1 | 0
  available: boolean
}

export interface EagleV2Dashboard {
  rows: EagleV2DashRow[]
  buys: number
  sells: number
  verdict: string
  icon: string
  tone: 'bull' | 'bear' | 'medium-bull' | 'medium-bear' | 'wait'
}

export interface EagleV2Result {
  modeName: string
  arrows: EagleV2Arrow[]
  levels: EagleV2Levels | null
  dashboard: EagleV2Dashboard
}

/** Chart bars plus the two higher-timeframe aggregations the signal test reads. */
interface Feed extends Bars {
  k1: number[]
  k2: number[]
  htf1: Bars
  htf2: Bars
}

function buildFeed(base: Bars, b1: Bucket | null, b2: Bucket | null): Feed {
  const feed: Feed = {
    t: base.t,
    h: base.h,
    l: base.l,
    k1: new Array<number>(base.t.length).fill(-1),
    k2: new Array<number>(base.t.length).fill(-1),
    htf1: { t: [], h: [], l: [] },
    htf2: { t: [], h: [], l: [] },
  }
  for (let i = 0; i < base.t.length; i++) {
    if (b1 !== null) feed.k1[i] = pushBar(feed.htf1, bucketStart(base.t[i], b1), base.h[i], base.l[i])
    if (b2 !== null) feed.k2[i] = pushBar(feed.htf2, bucketStart(base.t[i], b2), base.h[i], base.l[i])
  }
  return feed
}

/** True when src[c] is the extreme of [oldest, newest] as MT4's ArrayMaximum / ArrayMinimum pick it. */
function isExtreme(src: number[], c: number, newest: number, oldest: number, isHigh: boolean): boolean {
  if (c < 0 || c >= src.length) return false
  const v = src[c]
  for (let j = c + 1; j <= newest; j++) if (isHigh ? !(src[j] < v) : !(src[j] > v)) return false
  for (let j = c - 1; j >= oldest; j--) if (isHigh ? src[j] > v : src[j] < v) return false
  return true
}

/** Candidate test for bar c, evaluated with `nowIdx` as the newest closed bar. */
function isSignal(f: Feed, c: number, nowIdx: number, half: number, isHigh: boolean, use1: boolean, use2: boolean): boolean {
  const newest = Math.min(nowIdx, c + half)
  const oldest = Math.max(0, c - half)
  if (!(c >= 0 && c <= nowIdx && newest - oldest + 1 >= half)) return false
  if (!isExtreme(isHigh ? f.h : f.l, c, newest, oldest, isHigh)) return false
  if (use1) {
    const k = f.k1[c]
    if (!isExtreme(isHigh ? f.htf1.h : f.htf1.l, k, Math.min(f.htf1.t.length - 1, k + half), Math.max(0, k - half), isHigh)) return false
  }
  if (use2) {
    const k = f.k2[c]
    if (!isExtreme(isHigh ? f.htf2.h : f.htf2.l, k, Math.min(f.htf2.t.length - 1, k + half), Math.max(0, k - half), isHigh)) return false
  }
  return true
}

interface Stored {
  t: number
  b: number
  d: 1 | -1
  p: number
}

function verdictOf(buys: number, sells: number): Pick<EagleV2Dashboard, 'verdict' | 'icon' | 'tone'> {
  if (buys >= 5) return { verdict: 'Strong Bullish Trend', icon: '▲', tone: 'bull' }
  if (sells >= 5) return { verdict: 'Strong Bearish Trend', icon: '▼', tone: 'bear' }
  if (buys === 4) return { verdict: 'Medium Bullish Trend', icon: '▲', tone: 'medium-bull' }
  if (sells === 4) return { verdict: 'Medium Bearish Trend', icon: '▼', tone: 'medium-bear' }
  return { verdict: 'WAIT (No Clear Trend)', icon: '■', tone: 'wait' }
}

export function computeEagleV2(candles: Candle[], o: EagleV2Options): EagleV2Result {
  const mode = Math.max(0, Math.min(4, Math.round(o.mode)))
  const LEN = MODE_LEN[mode]
  const GAP = MODE_GAP[mode]
  const HALF = Math.floor(LEN / 2)
  const modeName = EAGLE_V2_MODE_NAMES[mode]
  const n = candles.length
  const emptyDash: EagleV2Dashboard = { rows: [], buys: 0, sells: 0, ...verdictOf(0, 0) }
  if (n === 0) return { modeName, arrows: [], levels: null, dashboard: emptyDash }

  const spacingMs = GAP * o.intervalMs
  const tick = o.tick > 0 ? o.tick : candles[n - 1].close * 1e-6
  const trv = trueRange(candles)
  const cm = minuteCode(o.intervalMs)
  const m1 = nextHigher1(cm)
  const m2 = nextHigher2(cm)
  const use1 = o.useHtf && m1 !== cm
  const use2 = use1 && m2 !== m1

  const base: Bars = { t: candles.map((c) => c.time), h: candles.map((c) => c.high), l: candles.map((c) => c.low) }
  const F = buildFeed(base, use1 ? bucketOfMinutes(m1) : null, use2 ? bucketOfMinutes(m2) : null)

  // Per-bar risk ATR: ta.sma(TR, riskLength), with high − low where it is zero or not yet defined.
  const riskSma = new Array<number>(n).fill(Number.NaN)
  let runSum = 0
  for (let i = 0; i < n; i++) {
    runSum += trv[i]
    if (i >= o.riskLength) runSum -= trv[i - o.riskLength]
    if (i >= o.riskLength - 1) riskSma[i] = runSum / o.riskLength
  }
  const riskAt = (b: number): number => {
    const v = riskSma[b]
    return Number.isFinite(v) && v !== 0 ? v : candles[b].high - candles[b].low
  }

  // MT4 iATR(14) on a new bar: the sum of the last 13 true ranges over 14.
  const atrNewBar = (b: number): number => {
    if (b < 12) return 0
    let s = 0
    for (let j = b - 12; j <= b; j++) s += trv[j]
    return s / 14
  }
  const range20 = (b: number): number => {
    if (b < 19) return 0
    let hi = -Infinity
    let lo = Infinity
    for (let j = b - 19; j <= b; j++) {
      hi = Math.max(hi, candles[j].high)
      lo = Math.min(lo, candles[j].low)
    }
    return (hi - lo) / 10
  }
  const offsetAt = (b: number): number => {
    if (o.zeroOffset) return 0
    let a = atrNewBar(b)
    if (!(a > 0)) a = range20(b)
    if (!(a > 0)) a = candles[b].close * 0.001
    return Math.max(a * 0.03, tick * 4)
  }

  const stored: Stored[] = []
  const store = (t: number, b: number, d: 1 | -1, p: number): void => {
    const cnt = stored.length
    for (let j = Math.max(0, cnt - 200); j < cnt; j++) if (stored[j].t === t) return
    if (cnt > 0 && !(d !== stored[cnt - 1].d && t - stored[cnt - 1].t >= spacingMs)) return
    stored.push({ t, b, d, p })
  }
  // The arrow offset is anchored to the signal's own bar (ATR at c+1), so a stored arrow never moves when later
  // candles arrive. Using the newest bar's ATR made every arrow shift with each new candle.
  const evalRange = (fromC: number, nowIdx: number): void => {
    for (let c = Math.max(0, fromC); c <= nowIdx; c++) {
      if (isSignal(F, c, nowIdx, HALF, true, use1, use2)) store(F.t[c], c, -1, F.h[c] + offsetAt(c + 1))
      if (isSignal(F, c, nowIdx, HALF, false, use1, use2)) store(F.t[c], c, 1, F.l[c] - offsetAt(c + 1))
    }
  }
  const startShift = (rates: number, sv13: number): number => {
    const sv14 = rates - LEN <= sv13 ? rates - LEN - 1 : sv13
    return Math.max(sv14, 1)
  }

  if (!o.liveHistory) {
    // On load: the whole input range once, with centred windows, ending at the forming bar.
    const b0 = n - 1
    const rates = b0 + 1
    if (rates >= LEN + 10) {
      const sv13 = o.showBars > 0 && o.showBars < rates ? o.showBars : rates - 1
      evalRange(b0 - startShift(rates, sv13), b0 - 1)
    }
  } else {
    // Bar by bar: each closed bar is evaluated when the next one opens, as the script does live.
    const lo = Math.max(0, n - 1 - Math.min(o.showBars, LIVE_REPLAY_BARS))
    for (let k = lo; k <= n - 2; k++) {
      const b0 = k + 1
      const rates = b0 + 1
      if (rates >= LEN + 10) evalRange(b0 - startShift(rates, HALF + 5), k)
    }
  }

  // Dashboard row for one period: its latest signal, computed on that period's own bars (closed bars only).
  const dashSignal = (base2: Bars, m: number): 1 | -1 | 0 => {
    const d1 = nextHigher1(m)
    const d2 = nextHigher2(m)
    const u1 = o.useHtf && d1 !== m
    const u2 = u1 && d2 !== d1
    const f = buildFeed(base2, u1 ? bucketOfMinutes(d1) : null, u2 ? bucketOfMinutes(d2) : null)
    const b0 = f.t.length - 1
    const rates = b0 + 1
    if (rates < LEN + 10) return 0
    const gapMs = GAP * m * 60_000
    let lastD: 1 | -1 | 0 = 0
    let lastT = 0
    const iStart = Math.min(1000, rates - LEN - 1)
    for (let i = iStart; i >= 1; i--) {
      const c = b0 - i
      if (lastD !== -1 && isSignal(f, c, b0 - 1, HALF, true, u1, u2)) {
        const t = f.t[c]
        if (lastT === 0 || t - lastT >= gapMs) {
          lastD = -1
          lastT = t
        }
      }
      if (lastD !== 1 && isSignal(f, c, b0 - 1, HALF, false, u1, u2)) {
        const t = f.t[c]
        if (lastT === 0 || t - lastT >= gapMs) {
          lastD = 1
          lastT = t
        }
      }
    }
    return lastD
  }

  const chartLast: 1 | -1 | 0 = stored.length ? stored[stored.length - 1].d : 0
  const rows: EagleV2DashRow[] = DASH_MINUTES.map((m, i) => {
    const name = DASH_NAMES[i]
    if (m === cm) return { name, minutes: m, value: chartLast, available: true }
    if (m < cm) return { name, minutes: m, value: 0, available: false }
    const bucket = bucketOfMinutes(m)
    if (bucket === null) return { name, minutes: m, value: 0, available: false }
    const agg = aggregate(candles, bucket).bars
    return { name, minutes: m, value: dashSignal(agg, m), available: true }
  })
  const buys = rows.filter((r) => r.value === 1).length
  const sells = rows.filter((r) => r.value === -1).length

  const arrows: EagleV2Arrow[] = stored.map((s) => ({ index: s.b, time: s.t, dir: s.d, price: s.p }))

  let levels: EagleV2Levels | null = null
  if (stored.length) {
    const s = stored[stored.length - 1]
    const b = s.b
    const entry = candles[b].close
    const risk = riskAt(b) * o.riskMultiplier
    const stop = s.d === 1 ? base.l[b] - risk : base.h[b] + risk
    const r = s.d === 1 ? entry - stop : stop - entry
    levels = {
      index: b,
      dir: s.d,
      entry,
      stop,
      targets: [1, 2, 3, 4, 5].map((k) => entry + s.d * r * k),
    }
  }

  return {
    modeName,
    arrows,
    levels,
    dashboard: { rows, buys, sells, ...verdictOf(buys, sells) },
  }
}
