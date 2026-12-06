// Types shared by the Telegram signal bot (src/bot/*). Pure data, no I/O.

import type { Candle } from '../core/types'
import type { EagleMode } from '../overlays/eagleScalpingModel'
import type { FpSetup } from '../overlays/footprintSignalsModel'

/** The three markets the bot covers: gold (Delta's XAUT perpetual), Bitcoin and Ether. */
export type BotSymbol = 'XAUTUSD' | 'BTCUSD' | 'ETHUSD'
export const BOT_SYMBOLS: BotSymbol[] = ['XAUTUSD', 'BTCUSD', 'ETHUSD']

export interface SymbolInfo {
  /** Short name used in headlines. */
  name: string
  /** Longer name used in image titles. */
  long: string
  /** Decimals shown for prices. */
  decimals: number
  /** Footprint price row (price units per row): gold 0.5, BTC 10, ETH 0.5 as in the footprint studies. */
  rowSize: number
}

export const SYMBOL_INFO: Record<BotSymbol, SymbolInfo> = {
  XAUTUSD: { name: 'GOLD', long: 'Gold (XAUT/USD)', decimals: 2, rowSize: 0.5 },
  BTCUSD: { name: 'BTC', long: 'Bitcoin (BTC/USD)', decimals: 1, rowSize: 10 },
  ETHUSD: { name: 'ETH', long: 'Ether (ETH/USD)', decimals: 2, rowSize: 0.5 },
}

export type AlertKind = 'indibot' | 'eagle' | 'footprint' | 'block'

/** Colour roles; the renderer maps them to the palette. */
export type Tone = 'long' | 'short' | 'entry' | 'stop' | 'target' | 'neutral' | 'info'

export interface SceneLine {
  price: number
  label: string
  tone: Tone
  /** Time the line starts (ms); defaults to the left edge. */
  from?: number
  dashed?: boolean
}

export interface SceneBox {
  t0: number
  /** null = runs to the right edge (and a little past the last bar). */
  t1: number | null
  top: number
  bottom: number
  tone: Tone
  label?: string
  /** Draw dimmer (older / secondary zones). */
  faint?: boolean
}

export interface SceneMarker {
  t: number
  price: number
  text: string
  tone: Tone
  pos: 'above' | 'below'
}

export interface SceneSeries {
  name: string
  /** One value per scene candle (null = no value). */
  values: (number | null)[]
  color: string
  width: number
}

export interface SceneVLine {
  t: number
  label: string
  tone: Tone
}

export interface SceneLadder {
  title: string
  /** Footprint rows of the signal bar, any order. */
  rows: { price: number; buy: number; sell: number }[]
}

export interface Scene {
  candles: Candle[]
  tfLabel: string
  lines: SceneLine[]
  boxes: SceneBox[]
  markers: SceneMarker[]
  series: SceneSeries[]
  vlines: SceneVLine[]
  ladder?: SceneLadder
  /** Per-candle delta (buy minus sell); when present a delta strip is drawn under the chart. */
  deltas?: number[]
  /** The signal bar, highlighted. */
  highlightTime?: number
}

export interface Alert {
  /** Unique, stable id used to avoid sending the same alert twice. */
  key: string
  kind: AlertKind
  symbol: BotSymbol
  tf: string
  /** Bar time (ms) the alert belongs to. */
  time: number
  /** 1 buy / -1 sell / 0 neutral (a block). */
  side: 1 | -1 | 0
  /** Title drawn on the image, e.g. "BUY · SUPER INDIBOT". */
  headline: string
  /** Telegram HTML caption, at most 1024 characters. */
  caption: string
  /** The same alert in plain language (no jargon), used when the config style is "simple". */
  simple: string
  scene: Scene
}

export interface BotConfig {
  symbols: BotSymbol[]
  /** Seconds between checks for newly closed bars. */
  pollSec: number
  /** "simple": short, plain trade calls. "detailed": the full technical caption. */
  style: 'simple' | 'detailed'
  /** Symbols that are posted Monday to Friday only (gold: its market is closed at weekends). */
  weekdaysOnly: BotSymbol[]
  /** Time zone the weekdays are counted in. */
  scheduleTimezone: string
  /** `skipSpent` overrides `eagleSkipSpent` for this watcher: post only signals whose first target is not yet reached. */
  eagle: { tf: string; mode: EagleMode; skipSpent?: boolean }[]
  indibot: { tf: string }[]
  footprint: { tf: string; setups?: Partial<Record<FpSetup, boolean>> }[]
  /** 1H / 4H block watcher: the chart timeframe it is evaluated on. */
  blocks: { tf: string } | null
  /** Eagle signals are skipped once price has already hit the stop or the first target since the pivot. */
  eagleSkipSpent: boolean
}

export const DEFAULT_CONFIG: BotConfig = {
  symbols: BOT_SYMBOLS,
  pollSec: 30,
  style: 'simple',
  weekdaysOnly: ['XAUTUSD'],
  scheduleTimezone: 'Asia/Kolkata',
  // 3m and 5m are busy: on gold alone SUPER INDIBOT fires ~16 / ~10 times and Eagle ~26 / ~15 times per trading
  // day, so the fast Eagle watchers post only fresh signals (first target not yet reached)
  eagle: [
    { tf: '3m', mode: 'Aggressive', skipSpent: true },
    { tf: '5m', mode: 'Aggressive', skipSpent: true },
    { tf: '15m', mode: 'Scalping' },
    { tf: '1h', mode: 'Day' },
  ],
  indibot: [{ tf: '3m' }, { tf: '5m' }, { tf: '15m' }, { tf: '1h' }],
  footprint: [{ tf: '3m' }, { tf: '5m' }, { tf: '15m' }],
  blocks: { tf: '1h' },
  eagleSkipSpent: false,
}

/** Seconds per timeframe string the bot accepts. */
export const TF_SECONDS: Record<string, number> = { '1m': 60, '3m': 180, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '2h': 7200, '4h': 14400 }
