// Telegram message text for the signal bot: clear, structured captions (HTML parse mode) a trader can act on
// at a glance. Pure functions; every caption stays under Telegram's 1024-character photo-caption limit.

import { SYMBOL_INFO, type BotSymbol } from './types.ts'

export const CAPTION_LIMIT = 1024

/** Escape text for Telegram's HTML parse mode. */
export const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function fmtPrice(symbol: BotSymbol, p: number): string {
  const d = SYMBOL_INFO[symbol].decimals
  return p.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })
}

/** Signed price difference, e.g. "+25.30" / "−25.30" (a real minus sign reads better in Telegram). */
export function fmtDiff(symbol: BotSymbol, d: number): string {
  const dec = SYMBOL_INFO[symbol].decimals
  const s = Math.abs(d).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec })
  return `${d < 0 ? '−' : '+'}${s}`
}

export function fmtPct(d: number, base: number): string {
  if (!(base > 0)) return ''
  const v = (d / base) * 100
  return `${v < 0 ? '−' : '+'}${Math.abs(v).toFixed(2)}%`
}

const IST = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })

/** "06 Dec 21:30 IST" */
export function fmtTime(ms: number): string {
  return `${IST.format(new Date(ms)).replace(',', '')} IST`
}

/** Bar-open time → the time the bar closed (open + timeframe). */
export const barClose = (openMs: number, tfSec: number): number => openMs + tfSec * 1000

export interface TradePlan {
  side: 1 | -1
  entry: number
  stop: number
  targets: number[]
}

const rOf = (plan: TradePlan, price: number): number => {
  const risk = Math.abs(plan.entry - plan.stop)
  return risk > 0 ? Math.abs(price - plan.entry) / risk : 0
}

const fmtR = (r: number): string => `${Number.isInteger(Math.round(r * 10) / 10) ? Math.round(r) : r.toFixed(1)}R`

/** Entry / stop / take-profit lines with distances, one per row, monospaced numbers. */
export function planLines(symbol: BotSymbol, plan: TradePlan, entryLabel = 'Entry'): string[] {
  const risk = Math.abs(plan.entry - plan.stop)
  const lines = [`📍 <b>${esc(entryLabel)}</b>  <code>${fmtPrice(symbol, plan.entry)}</code>`]
  lines.push(`🛑 <b>Stop</b>   <code>${fmtPrice(symbol, plan.stop)}</code>  (${fmtDiff(symbol, plan.stop - plan.entry)} · ${fmtPct(plan.stop - plan.entry, plan.entry)})`)
  plan.targets.forEach((t, i) => {
    const name = plan.targets.length > 1 ? `TP${i + 1}` : 'Target'
    lines.push(`🎯 <b>${name}</b>  <code>${fmtPrice(symbol, t)}</code>  (${fmtDiff(symbol, t - plan.entry)} · ${fmtR(rOf(plan, t))})`)
  })
  lines.push(`⚖️ 1R = <code>${fmtPrice(symbol, risk)}</code>`)
  return lines
}

const dirWord = (side: 1 | -1): string => (side > 0 ? 'BUY' : 'SELL')
const dirEmoji = (side: 1 | -1): string => (side > 0 ? '🟢' : '🔴')

/** Cut a caption to the Telegram limit without splitting an HTML tag. */
export function clipCaption(s: string): string {
  if (s.length <= CAPTION_LIMIT) return s
  const cut = s.slice(0, CAPTION_LIMIT - 1)
  const lt = cut.lastIndexOf('<')
  const gt = cut.lastIndexOf('>')
  return `${lt > gt ? cut.slice(0, lt) : cut}…`
}

// ---------------------------------------------------------------- SUPER INDIBOT ----------------------------------

export interface IndibotCaptionInput {
  symbol: BotSymbol
  tf: string
  /** Time the signal bar CLOSED (ms). */
  closedAt: number
  plan: TradePlan
  /** The previous posted signal, closed by this one: its result is shown as profit / loss. */
  prev?: { side: 1 | -1; entry: number; closedAt: number }
}

/** "Last signal SELL @ 4,201.30 (11 Dec 10:15 IST) → this one: +5.20 (+0.12%) ✅" */
export function prevSignalLine(i: IndibotCaptionInput): string | null {
  if (!i.prev) return null
  const pts = i.prev.side * (i.plan.entry - i.prev.entry)
  const mark = pts > 0 ? '✅ profit' : pts < 0 ? '❌ loss' : 'flat'
  return `Last signal ${dirWord(i.prev.side)} @ <code>${fmtPrice(i.symbol, i.prev.entry)}</code> (${fmtTime(i.prev.closedAt)}) closed <b>${fmtDiff(i.symbol, pts)}</b> (${fmtPct(pts, i.prev.entry)}) ${mark}`
}

export function captionIndibot(i: IndibotCaptionInput): string {
  const info = SYMBOL_INFO[i.symbol]
  const up = i.plan.side > 0
  const lines = [
    `${dirEmoji(i.plan.side)} <b>${dirWord(i.plan.side)} · ${esc(info.name)}</b> · ${esc(i.tf)}`,
    `🤖 <b>SUPER INDIBOT</b> — EMA 11 crossed ${up ? 'above' : 'below'} EMA 34`,
    '',
    ...planLines(i.symbol, i.plan, 'Entry (bar close)'),
    '',
    `⏱ ${fmtTime(i.closedAt)} · ${up ? 'bullish' : 'bearish'} ribbon flip`,
  ]
  const prev = prevSignalLine(i)
  if (prev) lines.push('', prev)
  return clipCaption(lines.join('\n'))
}

// ---------------------------------------------------------------- EAGLE SCALPING ------------------------------

export interface EagleCaptionInput {
  symbol: BotSymbol
  tf: string
  mode: string
  /** Time the pivot was CONFIRMED (the signal bar's close), ms. */
  confirmedAt: number
  pivotTime: number
  barsSincePivot: number
  plan: TradePlan
  /** Last closed price and its distance from the entry in R. */
  now: number
  rNow: number
  /** How many of the targets price has already reached since the pivot (Eagle confirms late). */
  reached: number
}

export function captionEagle(i: EagleCaptionInput): string {
  const info = SYMBOL_INFO[i.symbol]
  const buy = i.plan.side > 0
  const status =
    i.reached === 0
      ? `✅ <b>Fresh</b> — no target reached yet, price ${Math.abs(i.rNow) < 0.5 ? 'still near the entry' : i.rNow >= 0 ? 'moving your way' : 'pulled back toward the stop'}`
      : `⚠️ <b>Late</b> — ${i.reached === 1 ? 'TP1 is' : `TP1–TP${i.reached} are`} already behind price. The levels are shown for reference; the entry (pivot close) is no longer at market`
  const lines = [
    `${dirEmoji(i.plan.side)} <b>${dirWord(i.plan.side)} · ${esc(info.name)}</b> · ${esc(i.tf)}`,
    `🦅 <b>EAGLE SCALPING</b> · ${esc(i.mode)} mode — confirmed swing ${buy ? 'LOW' : 'HIGH'}`,
    status,
    '',
    ...planLines(i.symbol, i.plan, 'Entry (at confirmation)'),
    '',
    `📌 Pivot ${fmtTime(i.pivotTime)} · confirmed ${i.barsSincePivot} bars later`,
    `📈 Price now <code>${fmtPrice(i.symbol, i.now)}</code> (${i.rNow >= 0 ? '+' : '−'}${Math.abs(i.rNow).toFixed(2)}R from the entry)`,
  ]
  return clipCaption(lines.join('\n'))
}

// ---------------------------------------------------------------- VOLUME FOOTPRINT ----------------------------

export interface FootprintCaptionInput {
  symbol: BotSymbol
  tf: string
  closedAt: number
  setupLabel: string
  why: string
  plan: TradePlan
  /** True when the entry is a resting limit order, false when it is taken at the next open. */
  limit: boolean
  zone: [number, number]
}

export function captionFootprint(i: FootprintCaptionInput): string {
  const info = SYMBOL_INFO[i.symbol]
  const lines = [
    `${dirEmoji(i.plan.side)} <b>${dirWord(i.plan.side)} · ${esc(info.name)}</b> · ${esc(i.tf)}`,
    `👣 <b>VOLUME FOOTPRINT</b> — ${esc(i.setupLabel)}`,
    `<i>${esc(i.why)}</i>`,
    '',
    ...planLines(i.symbol, i.plan, i.limit ? 'Entry (limit)' : 'Entry (next open)'),
    '',
    `🧱 Zone <code>${fmtPrice(i.symbol, i.zone[0])}</code> – <code>${fmtPrice(i.symbol, i.zone[1])}</code>`,
    `⏱ ${fmtTime(i.closedAt)}`,
  ]
  return clipCaption(lines.join('\n'))
}

// ---------------------------------------------------------------- 1H / 4H BLOCKS ------------------------------

export interface BlockCaptionInput {
  symbol: BotSymbol
  tf: string
  side: 'high' | 'low'
  formedAt: number
  top: number
  bottom: number
  lowTfLevel: number
  highTfLevel: number
  price: number
  /** The other active block, for context. */
  other?: { side: 'high' | 'low'; top: number; bottom: number }
}

export function captionBlock(i: BlockCaptionInput): string {
  const info = SYMBOL_INFO[i.symbol]
  const res = i.side === 'high'
  // distance from price to the near edge of the zone: resistance sits above price, support below
  const gap = res ? i.bottom - i.price : i.price - i.top
  const where = gap >= 0 ? `${fmtPrice(i.symbol, gap)} ${res ? 'below' : 'above'} the zone` : 'inside / through the zone'
  const lines = [
    `${res ? '🟥' : '🟩'} <b>NEW 1H/4H ${res ? 'HIGH' : 'LOW'} BLOCK · ${esc(info.name)}</b>`,
    `🧱 <b>${res ? 'Resistance' : 'Support'} zone</b>  <code>${fmtPrice(i.symbol, i.bottom)}</code> – <code>${fmtPrice(i.symbol, i.top)}</code>`,
    `The 1H and 4H ${res ? 'highs' : 'lows'} lined up: 1H <code>${fmtPrice(i.symbol, i.lowTfLevel)}</code> · 4H <code>${fmtPrice(i.symbol, i.highTfLevel)}</code>`,
    '',
    `📈 Price <code>${fmtPrice(i.symbol, i.price)}</code> — ${where}`,
  ]
  if (i.other) lines.push(`↔️ Other side: ${i.other.side === 'high' ? 'resistance' : 'support'} <code>${fmtPrice(i.symbol, i.other.bottom)}</code> – <code>${fmtPrice(i.symbol, i.other.top)}</code>`)
  lines.push('', `⏱ Formed ${fmtTime(i.formedAt)} · ${esc(i.tf)} chart`)
  return clipCaption(lines.join('\n'))
}

/** One-line status message the bot posts when it starts. */
export function captionOnline(symbols: BotSymbol[], watchers: number, kinds: string[] = ['SUPER INDIBOT']): string {
  return `✅ <b>CandL signal bot online</b>\nTracking ${symbols.map((s) => esc(SYMBOL_INFO[s].name)).join(' · ')} — ${watchers} watchers (${kinds.map(esc).join(', ')}).`
}

// ---------------------------------------------------------------- plain-language captions -----------------------
// The same levels as the detailed captions above, said the way a person would post a trade: what to do, where the
// stop is, where the targets are, and one plain sentence on why. No R-multiples, no indicator jargon.

const simpleTargets = (symbol: BotSymbol, plan: TradePlan, max = 3): string => {
  const shown = plan.targets.slice(0, max).map((t) => `<code>${fmtPrice(symbol, t)}</code>`).join(' · ')
  return plan.targets.length > max ? `${shown} (+${plan.targets.length - max} more)` : shown
}

function simpleHead(symbol: BotSymbol, tf: string, plan: TradePlan, entryNote = ''): string[] {
  const buy = plan.side > 0
  return [
    `${dirEmoji(plan.side)} <b>${buy ? 'BUY' : 'SELL'} ${esc(SYMBOL_INFO[symbol].name)}</b> · ${esc(tf)}`,
    '',
    `${buy ? 'Buy' : 'Sell'} near <code>${fmtPrice(symbol, plan.entry)}</code>${entryNote}`,
    `Stop loss <code>${fmtPrice(symbol, plan.stop)}</code>`,
    `${plan.targets.length > 1 ? 'Targets' : 'Target'} ${simpleTargets(symbol, plan)}`,
  ]
}

export function simpleIndibot(i: IndibotCaptionInput): string {
  const up = i.plan.side > 0
  const prev = prevSignalLine(i)
  return clipCaption([...simpleHead(i.symbol, i.tf, i.plan), '', `Moving averages just turned ${up ? 'bullish' : 'bearish'} on the ${esc(i.tf)} chart.`, ...(prev ? ['', prev] : [])].join('\n'))
}

export function simpleEagle(i: EagleCaptionInput): string {
  const buy = i.plan.side > 0
  const note =
    i.reached > 0
      ? 'Part of this move has already happened, so wait for a pullback instead of chasing it.'
      : 'Price is still close to the entry.'
  return clipCaption([...simpleHead(i.symbol, i.tf, i.plan), '', `A swing ${buy ? 'low' : 'high'} was just confirmed on the ${esc(i.tf)} chart. ${note}`].join('\n'))
}

export function simpleFootprint(i: FootprintCaptionInput): string {
  const buy = i.plan.side > 0
  const label = i.setupLabel.toLowerCase()
  const why = label.includes('absorption')
    ? `${buy ? 'Sellers' : 'Buyers'} pushed price to the ${buy ? 'low' : 'high'} but the other side absorbed it.`
    : label.includes('trapped')
      ? `${buy ? 'Sellers' : 'Buyers'} got trapped at the ${buy ? 'low' : 'high'} and price reversed against them.`
      : label.includes('stacked')
        ? `${buy ? 'Buying' : 'Selling'} stacked up strongly and price is retesting that level.`
        : `Price made a new ${buy ? 'low' : 'high'} but the ${buy ? 'selling' : 'buying'} behind it is fading.`
  return clipCaption([...simpleHead(i.symbol, i.tf, i.plan, i.limit ? ' (limit order)' : ' (next candle)'), '', why].join('\n'))
}

export function simpleBlock(i: BlockCaptionInput): string {
  const res = i.side === 'high'
  const gap = res ? i.bottom - i.price : i.price - i.top
  const where = gap >= 0 ? `Price is ${fmtPrice(i.symbol, gap)} ${res ? 'below' : 'above'} it.` : 'Price is inside it right now.'
  return clipCaption(
    [
      `${res ? '🟥' : '🟩'} <b>${esc(SYMBOL_INFO[i.symbol].name)} — new ${res ? 'resistance' : 'support'} zone</b>`,
      '',
      `<code>${fmtPrice(i.symbol, i.bottom)}</code> – <code>${fmtPrice(i.symbol, i.top)}</code>`,
      `The 1H and 4H ${res ? 'highs' : 'lows'} lined up here. ${where}`,
    ].join('\n'),
  )
}

// ---------------------------------------------------------------- Bulb and arrow MTF ----------------------------

export interface BulbMtfCaptionInput {
  symbol: BotSymbol
  /** 'bulb' or 'rz' (Reversal Zone). */
  type: 'bulb' | 'rz'
  /** 1 all tops (red), 2 all bottoms (green). */
  state: number
  readings: { tf: string; price: number; rsi: number }[]
  price: number
  /** Close time of the 1H candle. */
  closedAt: number
  /** The other type's state across the four timeframes (1 / 2 / 0 mixed), for context. */
  other: number
}

const typeName = (t: 'bulb' | 'rz'): string => (t === 'bulb' ? 'bulbs' : 'Reversal Zones')
const sideName = (st: number): string => (st === 1 ? 'TOP (red)' : 'BOTTOM (green)')

export function captionBulbMtf(i: BulbMtfCaptionInput): string {
  const top = i.state === 1
  const lines = [
    `${top ? '🔴' : '🟢'} <b>${esc(SYMBOL_INFO[i.symbol].name)} — all 4 ${typeName(i.type)} ${sideName(i.state)}</b>`,
    `${i.readings.map((r) => r.tf).join(' · ')} are on the same side after the 1H close (Bulb and arrow MTF).`,
    '',
    ...i.readings.map((r) => `${top ? '🔺' : '🔻'} <b>${esc(r.tf)}</b>  <code>${fmtPrice(i.symbol, r.price)}</code>  RSI ${Number.isFinite(r.rsi) ? r.rsi.toFixed(1) : '—'}`),
    '',
    `📈 Price <code>${fmtPrice(i.symbol, i.price)}</code>`,
    `${i.type === 'bulb' ? 'Reversal Zones' : 'Bulbs'}: ${i.other === 0 ? 'mixed' : `all ${sideName(i.other)}`}`,
    '',
    `⏱ 1H close ${fmtTime(i.closedAt)}`,
  ]
  return clipCaption(lines.join('\n'))
}

export function simpleBulbMtf(i: BulbMtfCaptionInput): string {
  const top = i.state === 1
  return clipCaption(
    [
      `${top ? '🔴' : '🟢'} <b>${esc(SYMBOL_INFO[i.symbol].name)} — all 4 ${typeName(i.type)} ${sideName(i.state)}</b>`,
      '',
      `4H, 3H, 2H and 1H ${typeName(i.type)} all turned ${top ? 'top (overbought side)' : 'bottom (oversold side)'} at the 1H close.`,
      ...i.readings.map((r) => `${esc(r.tf)} <code>${fmtPrice(i.symbol, r.price)}</code>`),
      `Price now <code>${fmtPrice(i.symbol, i.price)}</code> · ${fmtTime(i.closedAt)}`,
    ].join('\n'),
  )
}

/** The detailed and the plain caption for one alert, built from the same inputs. */
export const both = <T>(detailed: (i: T) => string, simple: (i: T) => string, input: T): { caption: string; simple: string } => ({ caption: detailed(input), simple: simple(input) })

// ---------------------------------------------------------------- RZ + arrow trades (text only) -----------------

export interface RzArrowEntryInput {
  symbol: BotSymbol
  /** Arrow timeframe (30m / 1H). */
  tf: string
  side: 1 | -1
  /** Higher timeframes with the RZ label, and their RZ prices. */
  rzTfs: string[]
  rzPrices: number[]
  /** Arrow candles after the one the label sits on (0 = the same candle, negative = the arrow came first). */
  after: number
  entry: number
  stop: number
  entryT: number
  exitTfs: string[]
  /** The previous trade on this zone was stopped out and the condition holds again. */
  reentry?: boolean
}

const orList = (xs: string[]): string => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} or ${xs[xs.length - 1]}` : xs[0] ?? '')

export function textRzArrowEntry(i: RzArrowEntryInput): string {
  const buy = i.side === 1
  const name = esc(SYMBOL_INFO[i.symbol].name)
  const rz = i.rzTfs.join(' + ')
  const n = Math.abs(i.after)
  const cs = `${n} candle${n > 1 ? 's' : ''}`
  const when = i.after === 0 ? `on the same ${esc(i.tf)} candle as the label` : i.after > 0 ? `${cs} after the label (${esc(i.tf)})` : `first, ${cs} before the label (${esc(i.tf)}), no opposite arrow in between`
  return [
    `${buy ? '🟢' : '🔴'} <b>${name} ${buy ? 'BUY' : 'SELL'} — RZ ${esc(rz)} · ${esc(i.tf)} ${buy ? 'up' : 'down'} arrow</b>`,
    `${buy ? 'Green' : 'Red'} RZ ${i.rzTfs.map((t, k) => `${esc(t)} <code>${fmtPrice(i.symbol, i.rzPrices[k])}</code>`).join(', ')}`,
    `${buy ? 'Green up' : 'Red down'} arrow ${when}.`,
    ...(i.reentry ? ['↩️ Re-entry: the last trade on this zone hit its stop and the setup is valid again.'] : []),
    '',
    `📍 Entry  <code>${fmtPrice(i.symbol, i.entry)}</code>  (${esc(i.tf)} close)`,
    `🛑 Stop   <code>${fmtPrice(i.symbol, i.stop)}</code>  (${fmtDiff(i.symbol, i.stop - i.entry)}) — ${esc(rz)} RZ swing ${buy ? 'low' : 'high'}`,
    `🚪 Exit   first ${buy ? 'red' : 'green'} bulb on ${esc(orList(i.exitTfs))}`,
    `⏱ ${fmtTime(i.entryT)}`,
  ].join('\n')
}

export interface RzArrowExitInput {
  symbol: BotSymbol
  tf: string
  side: 1 | -1
  entry: number
  entryT: number
  stop: number
  exit: number
  exitT: number
  reason: 'bulb' | 'stop'
  exitTf: string | null
  rzTfs: string[]
}

export function textRzArrowExit(i: RzArrowExitInput): string {
  const buy = i.side === 1
  const name = esc(SYMBOL_INFO[i.symbol].name)
  const pts = (i.exit - i.entry) * i.side
  const risk = Math.abs(i.entry - i.stop)
  const r = risk > 0 ? ` (${pts < 0 ? '−' : '+'}${Math.abs(pts / risk).toFixed(1)}R)` : ''
  const why = i.reason === 'stop' ? 'stop hit' : `${buy ? 'red' : 'green'} bulb on ${esc(i.exitTf ?? '')}`
  return [
    `${pts >= 0 ? '✅' : '❌'} <b>${name} ${buy ? 'BUY' : 'SELL'} exit — ${why}</b>`,
    `Trade from RZ ${esc(i.rzTfs.join(' + '))} · ${esc(i.tf)} arrow, entered ${fmtTime(i.entryT)}`,
    '',
    `Entry <code>${fmtPrice(i.symbol, i.entry)}</code> → exit <code>${fmtPrice(i.symbol, i.exit)}</code>`,
    `Result <b>${fmtDiff(i.symbol, pts)}</b> points${r}`,
    `⏱ ${fmtTime(i.exitT)}`,
  ].join('\n')
}
