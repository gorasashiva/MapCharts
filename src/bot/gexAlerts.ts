// GEX level alerts for Telegram, from the GEX tab's own snapshots (gexindia, /var/lib/candl/gexindia/gex.sqlite3).
// Pure: the runner reads the snapshots and the candles and passes them in, with the clock.
//
// Trade ideas: the three short setups that beat their decoy levels in the Dec 6–19 2026 replay
// (research/gex-replay.mjs), checked on every closed 1m candle against the front expiry's latest levels:
//   • gold: a candle closes back below the call wall (CR) after the previous one closed above it
//   • gold: a candle trades up to the gamma flip (HVL) from below and closes back below it
//   • BTC: the same HVL rejection, only while net GEX is negative
// Each idea is scored like the replay: 1 ATR(14, 5m) each way from the close, first touch within 60 minutes.
//
// Imbalance: when the front expiry's call GEX is at least 2× its put GEX (or the other way round). Hysteresis: it is
// posted again only after the ratio has fallen back under 1.6× first, and the same side at most once per 3 hours.

import { emptyScene } from './detect.ts'
import { fmtPrice } from './format.ts'
import { SYMBOL_INFO, type Alert, type BotSymbol } from './types.ts'

export type GexLevel = 'cr' | 'ps' | 'hvl'
export type GexPattern = 'reject' | 'breakDown'

export interface GexSnap {
  expiry: string
  /** Poll time, ms. */
  ts: number
  spot: number
  callGex: number
  putGex: number
  net: number
  hvl: number
  cr: number
  ps: number
}

export interface Bar1m {
  /** Bar open time, ms. */
  time: number
  open: number
  high: number
  low: number
  close: number
}

export interface GexSetup {
  id: string
  symbol: BotSymbol
  level: GexLevel
  pattern: GexPattern
  /** Only while net GEX has this sign; 'all' = any. */
  regime: 'all' | 'negGEX' | 'posGEX'
  /** Replay result shown in the message: train / test first-touch win rate, events. */
  record: string
}

export const GEX_SETUPS: GexSetup[] = [
  { id: 'cr-break', symbol: 'XAUTUSD', level: 'cr', pattern: 'breakDown', regime: 'all', record: 'replay Dec 6–19: 56% / 67% wins, 61 trades' },
  { id: 'hvl-reject', symbol: 'XAUTUSD', level: 'hvl', pattern: 'reject', regime: 'all', record: 'replay Dec 6–19: 60% / 61% wins, 63 trades' },
  { id: 'hvl-reject', symbol: 'BTCUSD', level: 'hvl', pattern: 'reject', regime: 'negGEX', record: 'replay Dec 6–19: 61% / 62% wins, 47 trades' },
]

/** Polls older than this at a candle's close are not used (same as the replay). */
export const GEX_MAX_AGE_MS = 10 * 60_000
/** Minutes between two hits of the same level + pattern (the replay's debounce, counted on every hit). */
export const GEX_DEBOUNCE_MS = 15 * 60_000
/** Minutes until an idea is scored. */
export const GEX_WINDOW_MIN = 60
export const IMBALANCE_ON = 2
export const IMBALANCE_OFF = 1.6
export const IMBALANCE_COOLDOWN_MS = 3 * 3600_000

/** Expiries settle at 12:00 UTC on their date. */
export const expiryCutoff = (expiry: string): number => Date.parse(`${expiry}T12:00:00Z`)

/**
 * The front expiry's levels at `atMs`: of the newest poll per expiry at or before `atMs`, the expiry that settles
 * first (and has not settled yet). null when the newest poll is older than GEX_MAX_AGE_MS.
 */
export function frontSnap(rows: GexSnap[], atMs: number): GexSnap | null {
  const latest = new Map<string, GexSnap>()
  for (const r of rows) {
    if (r.ts > atMs || !(expiryCutoff(r.expiry) > r.ts)) continue
    const cur = latest.get(r.expiry)
    if (!cur || r.ts > cur.ts) latest.set(r.expiry, r)
  }
  let best: GexSnap | null = null
  for (const r of latest.values()) {
    if (atMs - r.ts > GEX_MAX_AGE_MS || !(expiryCutoff(r.expiry) > atMs)) continue
    if (!best || expiryCutoff(r.expiry) < expiryCutoff(best.expiry)) best = r
  }
  return best
}

/** Which of the two short patterns a candle makes at level L, given the previous candle's close. */
export function gexPatterns(prevClose: number, b: Bar1m, L: number): GexPattern[] {
  const hits: GexPattern[] = []
  if (prevClose < L && b.high >= L && b.close < L) hits.push('reject')
  if (prevClose > L && b.close < L) hits.push('breakDown')
  return hits
}

/** ATR14 (Wilder) of 5m candles, read as the last CLOSED 5m candle before the one containing `ms`. */
export function atr5At(bars5: Bar1m[], ms: number): number {
  const want = Math.floor(ms / 300_000) * 300_000 - 300_000
  let prev = NaN
  let sum = 0
  for (let i = 0; i < bars5.length; i++) {
    const b = bars5[i]
    const tr = i === 0 ? b.high - b.low : Math.max(b.high - b.low, Math.abs(b.high - bars5[i - 1].close), Math.abs(b.low - bars5[i - 1].close))
    if (i < 14) {
      sum += tr
      if (i === 13) prev = sum / 14
    } else prev = (prev * 13 + tr) / 14
    if (b.time === want) return i >= 13 ? prev : NaN
    if (b.time > want) return NaN
  }
  return NaN
}

export interface GexIdea {
  key: string
  setup: GexSetup
  symbol: BotSymbol
  /** Bar open time, ms; the idea is taken at its close. */
  barTime: number
  entry: number
  level: number
  atr: number
  stop: number
  target: number
  net: number
  expiry: string
}

/**
 * Ideas on the closed 1m candles newer than `sinceBar` (bar open time). `lastHit` = level|pattern → bar time of the
 * last hit (any regime), updated in place for the debounce. `snapAt(closeMs)` gives the front expiry's levels.
 */
export function gexIdeas(
  symbol: BotSymbol,
  bars: Bar1m[],
  bars5: Bar1m[],
  snapAt: (closeMs: number) => GexSnap | null,
  sinceBar: number,
  lastHit: Record<string, number>,
  setups: GexSetup[] = GEX_SETUPS,
): GexIdea[] {
  const mine = setups.filter((s) => s.symbol === symbol)
  if (!mine.length) return []
  const levels = [...new Set(mine.map((s) => s.level))]
  const out: GexIdea[] = []
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i]
    if (b.time <= sinceBar) continue
    const s = snapAt(b.time + 60_000)
    if (!s) continue
    const atr = atr5At(bars5, b.time)
    if (!(atr > 0)) continue
    for (const lv of levels) {
      const L = s[lv]
      if (!Number.isFinite(L) || L <= 0) continue
      for (const pat of gexPatterns(bars[i - 1].close, b, L)) {
        const hk = `${lv}|${pat}`
        if (b.time - (lastHit[hk] ?? -Infinity) < GEX_DEBOUNCE_MS) continue
        lastHit[hk] = b.time
        for (const setup of mine) {
          if (setup.level !== lv || setup.pattern !== pat) continue
          if (setup.regime === 'negGEX' && !(s.net < 0)) continue
          if (setup.regime === 'posGEX' && !(s.net > 0)) continue
          out.push({
            key: `gex|${symbol}|${setup.id}|${b.time}`, setup, symbol, barTime: b.time, entry: b.close, level: L, atr,
            stop: b.close + atr, target: b.close - atr, net: s.net, expiry: s.expiry,
          })
        }
      }
    }
  }
  return out
}

/** First touch of target / stop (1 ATR each way) in the 60 one-minute candles after the entry candle. */
export function scoreIdea(idea: Pick<GexIdea, 'barTime' | 'entry' | 'stop' | 'target'>, bars: Bar1m[]): { result: 'win' | 'loss' | 'none'; exit: number; complete: boolean } {
  const after = bars.filter((b) => b.time > idea.barTime && b.time <= idea.barTime + GEX_WINDOW_MIN * 60_000)
  for (const b of after) {
    const win = b.low <= idea.target
    const loss = b.high >= idea.stop
    if (win && loss) return { result: 'none', exit: b.close, complete: true }
    if (win) return { result: 'win', exit: idea.target, complete: true }
    if (loss) return { result: 'loss', exit: idea.stop, complete: true }
  }
  const last = after[after.length - 1]
  return { result: 'none', exit: last ? last.close : idea.entry, complete: after.length >= GEX_WINDOW_MIN }
}

// ---------------------------------------------------------------- imbalance -------------------------------------

/** Call GEX ÷ put GEX as "N× larger" with the side; side 0 when neither side reaches `on`. */
export function imbalanceOf(s: Pick<GexSnap, 'callGex' | 'putGex'>, on = IMBALANCE_ON): { side: 1 | -1 | 0; ratio: number } {
  const c = Math.abs(s.callGex)
  const p = Math.abs(s.putGex)
  if (!(c > 0) || !(p > 0)) return { side: 0, ratio: NaN }
  if (c >= on * p) return { side: 1, ratio: c / p }
  if (p >= on * c) return { side: -1, ratio: p / c }
  return { side: 0, ratio: Math.max(c / p, p / c) }
}

export interface ImbalanceState {
  /** Side currently alerted (0 = none). */
  armed: 1 | -1 | 0
  /** Last time (ms) each side was posted. */
  lastCalls: number
  lastPuts: number
}
export const emptyImbalance = (): ImbalanceState => ({ armed: 0, lastCalls: -Infinity, lastPuts: -Infinity })

/**
 * One step of the imbalance alarm. A side fires when it reaches 2× and is not already armed; it disarms once the
 * ratio is back under 1.6× (or flips). The same side is not posted twice within IMBALANCE_COOLDOWN_MS (the daily
 * expiry roll and noise around 1.6× would otherwise repeat it ~10 times a day on BTC in the Dec 6–19 data).
 */
export function imbalanceStep(st: ImbalanceState, s: Pick<GexSnap, 'callGex' | 'putGex'>, now: number): { state: ImbalanceState; fire: 1 | -1 | 0; ratio: number } {
  const cur = imbalanceOf(s)
  const next = { ...st }
  let fire: 1 | -1 | 0 = 0
  if (cur.side !== 0 && cur.side !== st.armed) {
    next.armed = cur.side
    const last = cur.side === 1 ? st.lastCalls : st.lastPuts
    if (now - last >= IMBALANCE_COOLDOWN_MS) fire = cur.side
    // the cooldown runs from the last time the side reached 2×, posted or not
    if (cur.side === 1) next.lastCalls = now
    else next.lastPuts = now
  } else if (st.armed !== 0 && cur.side === 0 && imbalanceOf(s, IMBALANCE_OFF).side !== st.armed) next.armed = 0
  return { state: next, fire, ratio: cur.ratio }
}

// ---------------------------------------------------------------- messages --------------------------------------

const name = (symbol: BotSymbol) => SYMBOL_INFO[symbol].long
const LEVEL_WORDS: Record<GexLevel, string> = { cr: 'call wall', ps: 'put wall', hvl: 'gamma flip level (HVL)' }
const LEVEL_SHORT: Record<GexLevel, string> = { cr: 'call wall', ps: 'put wall', hvl: 'HVL flip' }
const expiryWord = (e: string) => new Date(expiryCutoff(e)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const pts = (symbol: BotSymbol, v: number) => `${v >= 0 ? '+' : '−'}${fmtPrice(symbol, Math.abs(v))}`

function textAlert(key: string, symbol: BotSymbol, time: number, side: 1 | -1 | 0, headline: string, text: string, requires?: string): Alert {
  return { key, kind: 'gex', symbol, tf: '1m', time, side, headline, caption: text, simple: text, scene: emptyScene([], '1m'), textOnly: true, ...(requires ? { requires } : {}) }
}

export function ideaText(i: GexIdea): string {
  const f = (v: number) => `<code>${fmtPrice(i.symbol, v)}</code>`
  const why = i.setup.pattern === 'breakDown'
    ? `Price closed back <b>below the ${LEVEL_WORDS[i.setup.level]}</b> ${f(i.level)}.`
    : `Price pushed up to the <b>${LEVEL_WORDS[i.setup.level]}</b> ${f(i.level)} and closed back below it.`
  const regime = i.setup.regime === 'negGEX' ? '\nNet GEX is negative (moves tend to run further).' : ''
  return [
    `🔻 <b>SELL idea · ${name(i.symbol)} · GEX</b>`,
    '',
    why + regime,
    `Sell near ${f(i.entry)}`,
    `Target ${f(i.target)} · Stop ${f(i.stop)} (1 ATR = ${fmtPrice(i.symbol, i.atr)} pts each way)`,
    '',
    `Result in ${GEX_WINDOW_MIN} min. Forward test — ${i.setup.record}, before fees. Expiry ${expiryWord(i.expiry)}.`,
  ].join('\n')
}

export function ideaAlert(i: GexIdea): Alert {
  return textAlert(i.key, i.symbol, i.barTime + 60_000, -1, `SELL · GEX ${i.setup.id}`, ideaText(i))
}

export function resultText(i: Pick<GexIdea, 'symbol' | 'setup' | 'entry' | 'level'>, r: { result: 'win' | 'loss' | 'none'; exit: number }): string {
  const move = i.entry - r.exit
  const head = r.result === 'win' ? '✅ <b>Target hit</b>' : r.result === 'loss' ? '❌ <b>Stop hit</b>' : `➖ <b>No target or stop in ${GEX_WINDOW_MIN} min</b>`
  return `${head} · ${name(i.symbol)} GEX sell at the ${LEVEL_SHORT[i.setup.level]} ${fmtPrice(i.symbol, i.level)}\nSold ${fmtPrice(i.symbol, i.entry)} → ${fmtPrice(i.symbol, r.exit)} · ${pts(i.symbol, move)} pts`
}

export function resultAlert(i: Pick<GexIdea, 'key' | 'symbol' | 'setup' | 'entry' | 'level'>, r: { result: 'win' | 'loss' | 'none'; exit: number }, time: number): Alert {
  return textAlert(`${i.key}|result`, i.symbol, time, 0, 'GEX idea result', resultText(i, r), i.key)
}

export function imbalanceText(symbol: BotSymbol, side: 1 | -1, ratio: number, s: GexSnap): string {
  const f = (v: number) => `<code>${fmtPrice(symbol, v)}</code>`
  const big = side === 1 ? 'Calls' : 'Puts'
  const small = side === 1 ? 'puts' : 'calls'
  const meaning = side === 1
    ? 'Market makers are mostly long gamma here: they sell rallies and buy dips, so moves tend to slow down and price often stays between the walls.'
    : 'Market makers are mostly short gamma here: they sell into drops and buy into rises, so moves tend to speed up and levels break more easily.'
  return [
    `⚖️ <b>GEX imbalance · ${name(symbol)}</b>`,
    '',
    `<b>${big} are ${ratio.toFixed(1)}× ${small}</b> (expiry ${expiryWord(s.expiry)}).`,
    meaning,
    `Price ${f(s.spot)} · Call wall ${f(s.cr)} · Flip (HVL) ${f(s.hvl)} · Put wall ${f(s.ps)}`,
    '',
    'Context only, not a trade signal. Posted again after it drops back under 1.6× (at most once per 3 hours per side).',
  ].join('\n')
}

export function imbalanceAlert(symbol: BotSymbol, side: 1 | -1, ratio: number, s: GexSnap, now: number): Alert {
  return textAlert(`gexImb|${symbol}|${side}|${s.ts}`, symbol, now, 0, 'GEX imbalance', imbalanceText(symbol, side, ratio, s))
}
