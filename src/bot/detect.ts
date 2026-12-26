// Turns the platform's own indicator models into Telegram alerts. Each detector takes CLOSED candles and a
// `sinceTime` (bar time already handled) and returns an alert for every new signal after it, so a restart or a
// slow poll never repeats or skips one. Pure: no network, no clock reads.

import type { Candle } from '../core/types'
import { computeEagleScalping, EAGLE_DEFAULTS, type EagleMode } from '../overlays/eagleScalpingModel.ts'
import { computeSuperIndibot, SUPER_INDIBOT_DEFAULTS } from '../overlays/superIndibotModel.ts'
import { computeFootprintSignals, FP_SETUP_LABEL, FP_SIGNAL_DEFAULTS, type FpBar, type FpSetup } from '../overlays/footprintSignalsModel.ts'
import { computeHlBlocks, HL_BLOCKS_DEFAULTS } from '../overlays/hlBlocksModel.ts'
import { alignmentAt, rzArrowTrades, type MtfAlignSlot, type RzTf } from '../overlays/bulbArrowMtfModel.ts'
import { barClose, both, clipCaption, captionBlock, captionBulbMtf, captionEagle, captionFootprint, captionIndibot, simpleBlock, simpleBulbMtf, simpleEagle, simpleFootprint, simpleIndibot, textRzArrowEntry, textRzArrowExit } from './format.ts'
import { SYMBOL_INFO, TF_SECONDS, type Alert, type BotSymbol, type Scene, type SceneBox, type SceneLine } from './types.ts'
import { isProbableProfit, PROBABLE_PROFIT_TAG } from './probableProfit.ts'

/** Candles whose bar has fully closed at `now`. */
export function closedOnly(candles: Candle[], tf: string, now: number): Candle[] {
  const ms = (TF_SECONDS[tf] ?? 0) * 1000
  return candles.filter((c) => c.time + ms <= now)
}

const WINDOW = 90

export function emptyScene(candles: Candle[], tf: string): Scene {
  return { candles, tfLabel: tf, lines: [], boxes: [], markers: [], series: [], vlines: [] }
}

/** Entry / stop / targets as chart lines and the risk / reward shading used by the indicators. */
function tradeLevels(plan: { side: 1 | -1; entry: number; stop: number; targets: number[] }, from: number, targetLabel: (i: number, n: number) => string): { lines: SceneLine[]; boxes: SceneBox[] } {
  const lines: SceneLine[] = [
    { price: plan.entry, label: 'Entry', tone: 'entry', from },
    { price: plan.stop, label: 'SL', tone: 'stop', from },
    ...plan.targets.map((t, i): SceneLine => ({ price: t, label: targetLabel(i, plan.targets.length), tone: 'target', from })),
  ]
  const far = plan.targets.length ? plan.targets[plan.targets.length - 1] : plan.entry
  const boxes: SceneBox[] = [
    { t0: from, t1: null, top: Math.max(plan.entry, plan.stop), bottom: Math.min(plan.entry, plan.stop), tone: 'stop' },
    { t0: from, t1: null, top: Math.max(plan.entry, far), bottom: Math.min(plan.entry, far), tone: 'target' },
  ]
  return { lines, boxes }
}

// ---------------------------------------------------------------- SUPER INDIBOT ----------------------------------

const BULL_RIBBON = ['#1573d4', '#3096ff', '#57abff', '#85c2ff', '#9bcdff', '#b3d9ff', '#c9e5ff', '#dfecfb']

/**
 * `postable(closedAt)` says whether a signal was posted (gold at weekends is not); each alert carries the result of
 * the previous posted signal, which this one closes.
 */
export function indibotAlerts(symbol: BotSymbol, tf: string, candles: Candle[], sinceTime: number, postable: (closedAt: number) => boolean = () => true): Alert[] {
  const r = computeSuperIndibot(candles, SUPER_INDIBOT_DEFAULTS)
  const tfSec = TF_SECONDS[tf]
  const out: Alert[] = []
  const last = candles.length - 1
  let prev: { side: 1 | -1; entry: number; closedAt: number } | undefined
  for (const t of r.trades) {
    const bar = candles[t.index]
    if (!bar || !Number.isFinite(t.stop)) continue
    const closedAt = barClose(bar.time, tfSec)
    const before = prev
    if (postable(closedAt)) prev = { side: t.dir, entry: t.entry, closedAt }
    if (bar.time <= sinceTime) continue
    const plan = { side: t.dir, entry: t.entry, stop: t.stop, targets: t.targets }
    const start = Math.max(0, last - WINDOW + 1)
    const win = candles.slice(start)
    const scene = emptyScene(win, tf)
    const bull = t.dir > 0
    // the ribbon: the eight EMAs (blue shades when bullish, grey when bearish) and the slow 200 EMA
    r.emas.forEach((vals, k) => scene.series.push({ name: `EMA ${SUPER_INDIBOT_DEFAULTS.emaLengths[k]}`, values: vals.slice(start), color: bull ? BULL_RIBBON[k] : '#8a94a6', width: k === 1 || k === 7 ? 2 : 1.2 }))
    scene.series.push({ name: 'EMA 200', values: r.extraEma.slice(start), color: '#a35cff', width: 2 })
    const lv = tradeLevels(plan, bar.time, (i, n) => (n > 1 ? `TP${i + 1}` : 'TP'))
    scene.lines.push(...lv.lines)
    scene.boxes.push(...lv.boxes)
    scene.markers.push({ t: bar.time, price: bull ? bar.low : bar.high, text: bull ? 'BUY' : 'SELL', tone: bull ? 'long' : 'short', pos: bull ? 'below' : 'above' })
    scene.highlightTime = bar.time
    const text = both(captionIndibot, simpleIndibot, { symbol, tf, closedAt, plan, prev: before })
    // ETH / BTC alerts in the day-and-time slots that were profitable: a first line saying so
    const star = isProbableProfit(symbol, closedAt) ? `<b>${PROBABLE_PROFIT_TAG}</b>\n` : ''
    out.push({
      key: `indibot|${symbol}|${tf}|${bar.time}`,
      kind: 'indibot',
      symbol,
      tf,
      time: bar.time,
      side: t.dir,
      headline: `${bull ? 'BUY' : 'SELL'} · SUPER INDIBOT`,
      caption: star ? clipCaption(star + text.caption) : text.caption,
      simple: star ? clipCaption(star + text.simple) : text.simple,
      scene,
    })
  }
  return out
}

// ---------------------------------------------------------------- EAGLE SCALPING ------------------------------

export function eagleAlerts(symbol: BotSymbol, tf: string, candles: Candle[], mode: EagleMode, sinceTime: number, skipSpent: boolean): Alert[] {
  // entry 'confirmation': the trade starts on the bar that confirmed the pivot, so it is tradeable the moment it is posted
  const r = computeEagleScalping(candles, { ...EAGLE_DEFAULTS, mode, entry: 'confirmation' })
  const tfSec = TF_SECONDS[tf]
  const last = candles.length - 1
  const out: Alert[] = []
  for (const s of r.signals) {
    const conf = candles[s.confirmedAt]
    const pivot = candles[s.index]
    if (!conf || !pivot || conf.time <= sinceTime) continue
    const after = candles.slice(s.entryIndex + 1)
    const hitStop = after.some((c) => (s.dir > 0 ? c.low <= s.stop : c.high >= s.stop))
    // Eagle confirms its pivot many bars late, so price has often run already: count the targets behind price
    const reached = s.targets.filter((tp) => after.some((c) => (s.dir > 0 ? c.high >= tp : c.low <= tp))).length
    // a stopped-out signal is dead; with skipSpent, one whose first target is gone is skipped too
    if (hitStop || (skipSpent && reached > 0)) continue
    const plan = { side: s.dir, entry: s.entry, stop: s.stop, targets: s.targets }
    const risk = Math.abs(s.entry - s.stop)
    const now = candles[last].close
    const rNow = risk > 0 ? (s.dir * (now - s.entry)) / risk : 0
    const start = Math.max(0, Math.min(s.index - 40, last - WINDOW + 1))
    const scene = emptyScene(candles.slice(start), tf)
    const lv = tradeLevels(plan, conf.time, (i) => `TP${i + 1}`)
    scene.lines.push(...lv.lines)
    scene.boxes.push(...lv.boxes)
    const buy = s.dir > 0
    scene.markers.push({ t: conf.time, price: buy ? conf.low : conf.high, text: buy ? 'BUY' : 'SELL', tone: buy ? 'long' : 'short', pos: buy ? 'below' : 'above' })
    scene.vlines.push({ t: pivot.time, label: buy ? 'swing low' : 'swing high', tone: 'info' })
    scene.highlightTime = conf.time
    out.push({
      key: `eagle|${symbol}|${tf}|${mode}|${pivot.time}`,
      kind: 'eagle',
      symbol,
      tf,
      time: conf.time,
      side: s.dir,
      headline: `${buy ? 'BUY' : 'SELL'} · EAGLE SCALPING · ${mode} mode`,
      ...both(captionEagle, simpleEagle, { symbol, tf, mode, confirmedAt: barClose(conf.time, tfSec), pivotTime: pivot.time, barsSincePivot: s.confirmedAt - s.index, plan, now, rNow, reached }),
      scene,
    })
  }
  return out
}

// ---------------------------------------------------------------- VOLUME FOOTPRINT ----------------------------

export type Print = [timeMs: number, price: number, qtyBase: number, side: 1 | -1]

/**
 * Builds footprint bars (volume at price split by aggressor) one print at a time, so a long tape file can be
 * streamed through it without ever holding the prints in memory. Prints must arrive in time order; a bar that
 * would still be forming at `now` is left out.
 */
export class FpBuilder {
  readonly bars: FpBar[] = []
  private cur: FpBar | null = null
  private readonly ms: number
  private readonly rowSize: number
  private readonly now: number
  /** Set once a print belongs to a bar that has not closed yet: everything after it is ignored. */
  done = false

  // plain fields, not parameter properties: Node's strip-only TypeScript mode (what the server runs) rejects those
  constructor(tf: string, rowSize: number, now: number) {
    this.ms = (TF_SECONDS[tf] ?? 0) * 1000
    this.rowSize = rowSize
    this.now = now
  }

  add(t: number, p: number, q: number, s: number): void {
    if (this.done) return
    const open = Math.floor(t / this.ms) * this.ms
    if (open + this.ms > this.now) {
      this.done = true // bar still forming
      return
    }
    if (!this.cur || this.cur.time !== open) {
      this.cur = { time: open, open: p, high: p, low: p, close: p, rows: new Map() }
      this.bars.push(this.cur)
    }
    const cur = this.cur
    if (p > cur.high) cur.high = p
    if (p < cur.low) cur.low = p
    cur.close = p
    const row = Math.floor(p / this.rowSize)
    const e = cur.rows.get(row) ?? [0, 0]
    e[s > 0 ? 0 : 1] += q
    cur.rows.set(row, e)
  }
}

/** Footprint bars from raw prints, closed bars only. */
export function buildFpBars(prints: Print[], tf: string, rowSize: number, now: number): FpBar[] {
  const b = new FpBuilder(tf, rowSize, now)
  for (const [t, p, q, s] of prints) b.add(t, p, q, s)
  return b.bars
}

export function footprintAlerts(symbol: BotSymbol, tf: string, bars: FpBar[], sinceTime: number, setups?: Partial<Record<FpSetup, boolean>>): Alert[] {
  if (bars.length < 40) return []
  const rowSize = SYMBOL_INFO[symbol].rowSize
  const tfSec = TF_SECONDS[tf]
  const { trades, stats } = computeFootprintSignals(bars, rowSize, { setups: { ...FP_SIGNAL_DEFAULTS.setups, ...setups } })
  const last = bars.length - 1
  const out: Alert[] = []
  for (const t of trades) {
    // actionable only: waiting for its entry (next open / limit) or just filled
    if (t.outcome !== 'pending' && t.outcome !== 'open') continue
    const sig = bars[t.signalIndex]
    const seenAt = bars[Math.min(last, Math.max(t.signalIndex, t.entryIndex))]
    if (!sig || !seenAt || seenAt.time <= sinceTime) continue
    const plan = { side: t.side, entry: t.entry, stop: t.stop, targets: [t.target] }
    const start = Math.max(0, last - WINDOW + 1)
    const win = bars.slice(start)
    const scene = emptyScene(
      win.map((b, k) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: stats[start + k]?.vol ?? 0 })),
      tf,
    )
    const buy = t.side > 0
    const lv = tradeLevels(plan, sig.time, () => 'Target')
    scene.lines.push(...lv.lines)
    scene.boxes.push(...lv.boxes)
    scene.boxes.push({ t0: sig.time, t1: null, top: t.zone[1], bottom: t.zone[0], tone: 'info', label: t.setup === 'stack' ? 'stack' : 'signal bar' })
    scene.markers.push({ t: sig.time, price: buy ? sig.low : sig.high, text: buy ? 'BUY' : 'SELL', tone: buy ? 'long' : 'short', pos: buy ? 'below' : 'above' })
    scene.deltas = win.map((_, k) => stats[start + k]?.delta ?? 0)
    scene.highlightTime = sig.time
    scene.ladder = {
      title: `Signal bar footprint · ${new Date(sig.time).toISOString().slice(11, 16)}Z`,
      rows: [...sig.rows.entries()].map(([row, [buyVol, sellVol]]) => ({ price: (row + 0.5) * rowSize, buy: buyVol, sell: sellVol })),
    }
    out.push({
      key: `footprint|${symbol}|${tf}|${t.setup}|${sig.time}`,
      kind: 'footprint',
      symbol,
      tf,
      time: seenAt.time,
      side: t.side,
      headline: `${buy ? 'BUY' : 'SELL'} · FOOTPRINT ${FP_SETUP_LABEL[t.setup].toUpperCase()}`,
      ...both(captionFootprint, simpleFootprint, { symbol, tf, closedAt: barClose(sig.time, tfSec), setupLabel: FP_SETUP_LABEL[t.setup], why: t.why, plan, limit: t.setup === 'stack', zone: t.zone }),
      scene,
    })
  }
  return out
}

// ---------------------------------------------------------------- 1H / 4H BLOCKS ------------------------------

/** New 1H/4H high / low confluence zones. `candles` are on the block timeframe (1h) and include the forming bar. */
export function blockAlerts(symbol: BotSymbol, tf: string, candles: Candle[], sinceTime: number): Alert[] {
  const tfSec = TF_SECONDS[tf]
  const r = computeHlBlocks(candles, HL_BLOCKS_DEFAULTS, tfSec)
  if (r.error || !candles.length) return []
  const last = candles.length - 1
  const price = candles[last].close
  const active = r.zones.filter((z) => z.right === null)
  const out: Alert[] = []
  for (const z of r.zones) {
    if (z.time <= sinceTime) continue
    const otherZ = active.filter((a) => a.side !== z.side).sort((a, b) => b.time - a.time)[0]
    const start = Math.max(0, last - 72 + 1)
    const scene = emptyScene(candles.slice(start), tf)
    const res = z.side === 'high'
    scene.boxes.push({ t0: z.left, t1: null, top: z.top, bottom: z.bottom, tone: res ? 'short' : 'long', label: res ? 'NEW 1H/4H HIGH BLOCK' : 'NEW 1H/4H LOW BLOCK' })
    if (otherZ) scene.boxes.push({ t0: otherZ.left, t1: null, top: otherZ.top, bottom: otherZ.bottom, tone: otherZ.side === 'high' ? 'short' : 'long', label: otherZ.side === 'high' ? '1H/4H high block' : '1H/4H low block', faint: true })
    scene.lines.push({ price: z.lowTfLevel, label: `1H ${res ? 'high' : 'low'}`, tone: 'info', from: z.left, dashed: true }, { price: z.highTfLevel, label: `4H ${res ? 'high' : 'low'}`, tone: 'info', from: z.left, dashed: true })
    scene.vlines.push({ t: z.left, label: '4H candle', tone: 'neutral' })
    scene.highlightTime = z.time
    out.push({
      key: `block|${symbol}|${tf}|${z.side}|${z.time}`,
      kind: 'block',
      symbol,
      tf,
      time: z.time,
      side: 0,
      headline: res ? 'NEW 1H/4H HIGH BLOCK · RESISTANCE' : 'NEW 1H/4H LOW BLOCK · SUPPORT',
      ...both(captionBlock, simpleBlock, { symbol, tf, side: z.side, formedAt: z.time, top: z.top, bottom: z.bottom, lowTfLevel: z.lowTfLevel, highTfLevel: z.highTfLevel, price, other: otherZ ? { side: otherZ.side, top: otherZ.top, bottom: otherZ.bottom } : undefined }),
      scene,
    })
  }
  return out
}

// ---------------------------------------------------------------- Bulb and arrow MTF -----------------------------

/**
 * After each closed 1H candle newer than `sinceTime`: one alert when the bulbs of all four top-down timeframes
 * newly sit on the same side (all tops or all bottoms), and one when the Reversal Zones do. Each timeframe is read
 * from its own candles (`slots`, e.g. the feed's 4H / 2H and 3H built from 1H) with the forming candle completed
 * from the 1H candles, as the chart indicator shows it at that close. `base` = closed 1H candles.
 */
export function bulbMtfAlerts(symbol: BotSymbol, base: Candle[], slots: MtfAlignSlot[], sinceTime: number): Alert[] {
  const baseMs = 3_600_000
  const out: Alert[] = []
  const n = base.length
  if (n < 3) return out
  let first = n - 1
  while (first > 1 && base[first - 1].time > sinceTime) first--
  let prev = alignmentAt(base, baseMs, slots, first - 1)
  for (let i = first; i < n; i++) {
    const cur = alignmentAt(base, baseMs, slots, i)
    if (base[i].time > sinceTime) {
      for (const type of ['bulb', 'rz'] as const) {
        const st = type === 'bulb' ? cur.bulbAll : cur.rzAll
        const was = type === 'bulb' ? prev.bulbAll : prev.rzAll
        if (!st || st === was) continue
        const readings = cur[type]
        const top = st === 1
        const start = Math.max(0, i - 72 + 1)
        const scene = emptyScene(base.slice(start, i + 1), '1H')
        for (const r of readings) if (Number.isFinite(r.price)) scene.lines.push({ price: r.price, label: `${r.tf} ${type === 'bulb' ? 'bulb' : 'RZ'}`, tone: top ? 'short' : 'long', dashed: type === 'bulb' })
        scene.highlightTime = base[i].time
        out.push({
          key: `bulbmtf|${symbol}|${type}|${st}|${base[i].time}`,
          kind: 'bulbmtf',
          symbol,
          tf: '1h',
          time: base[i].time,
          side: 0,
          headline: `ALL 4 ${type === 'bulb' ? 'BULBS' : 'REVERSAL ZONES'} ${top ? 'TOP' : 'BOTTOM'} · 4H 3H 2H 1H`,
          ...both(captionBulbMtf, simpleBulbMtf, {
            symbol,
            type,
            state: st,
            readings: readings.map((r) => ({ tf: r.tf, price: r.price, rsi: r.rsi })),
            price: base[i].close,
            closedAt: base[i].time + baseMs,
            other: type === 'bulb' ? cur.rzAll : cur.bulbAll,
          }),
          scene,
        })
      }
    }
    prev = cur
  }
  return out
}

// ---------------------------------------------------------------- RZ + arrow trades -------------------------------

/**
 * Entry and exit alerts (text only) of the higher-timeframe RZ + arrow trades: RZ labels on `htfs` (4H / 3H), arrows
 * on `arrowTfs` (30m / 1H, separate alerts), exits on `exitTfs` bulbs; `fine` = the smallest closed candles. Only
 * events at a close after `sinceClose` are returned; an exit is sent only if its entry was (`requires`).
 */
/** An RZ + arrow trade still open after the last closed candle: its stop is watched on the live price. */
export interface RzOpenTrade {
  key: string
  symbol: BotSymbol
  tf: string
  side: 1 | -1
  entry: number
  entryT: number
  stop: number
  rzTfs: string[]
}

export function rzArrowAlerts(symbol: BotSymbol, htfs: RzTf[], arrowTfs: RzTf[], exitTfs: RzTf[], fine: RzTf, sinceClose: number, open?: RzOpenTrade[], rearm = false): Alert[] {
  const out: Alert[] = []
  if (!fine.bars.length) return out
  const names = exitTfs.map((t) => t.name)
  for (const t of rzArrowTrades(htfs, arrowTfs, exitTfs, fine, rearm ? { rearmOnLabelMove: true } : {})) {
    const entryKey = `rzarrow|${symbol}|${t.tf}|${t.side}|${t.entryT}`
    const common = { kind: 'rzarrow' as const, symbol, tf: t.tf, side: t.side, scene: emptyScene([], t.tf), textOnly: true }
    if (t.entryT > sinceClose) {
      const text = textRzArrowEntry({ symbol, tf: t.tf, side: t.side, rzTfs: t.rzTfs, rzPrices: t.rzPrices, after: t.after, entry: t.entry, stop: t.stop, entryT: t.entryT, exitTfs: names, reentry: t.reentry })
      out.push({ ...common, key: entryKey, time: t.entryT, headline: `${t.side === 1 ? 'BUY' : 'SELL'} · RZ ${t.rzTfs.join('+')} + ${t.tf} arrow`, caption: text, simple: text })
    }
    if (t.exitT === null) open?.push({ key: entryKey, symbol, tf: t.tf, side: t.side, entry: t.entry, entryT: t.entryT, stop: t.stop, rzTfs: t.rzTfs })
    if (t.exitT !== null && t.exitT > sinceClose && t.exitReason && Number.isFinite(t.exit)) {
      const text = textRzArrowExit({ symbol, tf: t.tf, side: t.side, entry: t.entry, entryT: t.entryT, stop: t.stop, exit: t.exit as number, exitT: t.exitT, reason: t.exitReason, exitTf: t.exitTf, rzTfs: t.rzTfs })
      out.push({ ...common, key: `${entryKey}|exit`, time: t.exitT, headline: `${t.side === 1 ? 'BUY' : 'SELL'} exit · ${t.tf}`, caption: text, simple: text, requires: entryKey })
    }
  }
  return out.sort((a, b) => a.time - b.time)
}

/**
 * Stop alerts as soon as the live price reaches an open trade's stop, without waiting for the candle to close.
 * `live` = the newest candle (usually still forming) of the smallest timeframe. The key is the trade's exit key,
 * so the same stop found again at the candle close is not sent twice.
 */
export function rzArrowLiveStops(open: RzOpenTrade[], live: Candle | undefined, now: number): Alert[] {
  if (!live) return []
  const out: Alert[] = []
  for (const t of open) {
    if (live.time < t.entryT) continue // a candle from before the entry
    if (t.side === 1 ? live.low > t.stop : live.high < t.stop) continue
    const text = textRzArrowExit({ symbol: t.symbol, tf: t.tf, side: t.side, entry: t.entry, entryT: t.entryT, stop: t.stop, exit: t.stop, exitT: now, reason: 'stop', exitTf: null, rzTfs: t.rzTfs })
    out.push({ kind: 'rzarrow', symbol: t.symbol, tf: t.tf, side: t.side, scene: emptyScene([], t.tf), textOnly: true, key: `${t.key}|exit`, time: now, headline: `${t.side === 1 ? 'BUY' : 'SELL'} exit · ${t.tf}`, caption: text, simple: text, requires: t.key })
  }
  return out
}
