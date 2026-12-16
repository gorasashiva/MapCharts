// Reads and checks the bot's config (bot/config.json), so a typo fails loudly at start-up instead of silently
// watching the wrong thing. Only gold, BTC and ETH are accepted: the bot is deliberately limited to those three.

import { DEFAULT_CONFIG, BOT_SYMBOLS, TF_SECONDS, type BotConfig, type BotSymbol } from './types.ts'

const MODES = ['Aggressive', 'Scalping', 'Day', 'Swing', 'Lazy'] as const
const SETUPS = ['stack', 'absorb', 'trap', 'diverge'] as const

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)

/** Accept a user's partial config on top of the defaults; throw a clear message when something is not allowed. */
export function parseConfig(input: unknown): BotConfig {
  if (input === undefined || input === null) return structuredClone(DEFAULT_CONFIG)
  if (!isObj(input)) throw new Error('config must be a JSON object')
  const c = structuredClone(DEFAULT_CONFIG)

  if (input.symbols !== undefined) {
    if (!Array.isArray(input.symbols) || !input.symbols.length) throw new Error('symbols must be a non-empty list')
    for (const s of input.symbols) if (!BOT_SYMBOLS.includes(s as BotSymbol)) throw new Error(`symbol "${String(s)}" is not allowed: the bot only covers ${BOT_SYMBOLS.join(', ')}`)
    c.symbols = [...new Set(input.symbols as BotSymbol[])]
  }
  if (input.pollSec !== undefined) {
    const n = Number(input.pollSec)
    if (!(n >= 10 && n <= 600)) throw new Error('pollSec must be between 10 and 600')
    c.pollSec = n
  }
  if (input.style !== undefined) {
    if (input.style !== 'simple' && input.style !== 'detailed') throw new Error('style must be "simple" or "detailed"')
    c.style = input.style
  }
  if (input.weekdaysOnly !== undefined) {
    if (!Array.isArray(input.weekdaysOnly)) throw new Error('weekdaysOnly must be a list of symbols')
    for (const s of input.weekdaysOnly) if (!BOT_SYMBOLS.includes(s as BotSymbol)) throw new Error(`weekdaysOnly: "${String(s)}" is not one of ${BOT_SYMBOLS.join(', ')}`)
    c.weekdaysOnly = [...new Set(input.weekdaysOnly as BotSymbol[])]
  }
  if (input.scheduleTimezone !== undefined) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: String(input.scheduleTimezone) })
    } catch {
      throw new Error(`scheduleTimezone "${String(input.scheduleTimezone)}" is not a valid time zone (e.g. Asia/Kolkata)`)
    }
    c.scheduleTimezone = String(input.scheduleTimezone)
  }
  const tf = (v: unknown, where: string): string => {
    if (typeof v !== 'string' || !(v in TF_SECONDS)) throw new Error(`${where}: timeframe "${String(v)}" is not one of ${Object.keys(TF_SECONDS).join(', ')}`)
    return v
  }
  const list = (v: unknown, where: string): Record<string, unknown>[] => {
    if (!Array.isArray(v)) throw new Error(`${where} must be a list`)
    return v.map((e) => {
      if (!isObj(e)) throw new Error(`${where}: each entry must be an object`)
      return e
    })
  }
  if (input.eagle !== undefined) {
    c.eagle = list(input.eagle, 'eagle').map((e) => {
      if (!MODES.includes(e.mode as (typeof MODES)[number])) throw new Error(`eagle: mode "${String(e.mode)}" is not one of ${MODES.join(', ')}`)
      return { tf: tf(e.tf, 'eagle'), mode: e.mode as (typeof MODES)[number], ...(e.skipSpent !== undefined ? { skipSpent: Boolean(e.skipSpent) } : {}) }
    })
  }
  if (input.indibot !== undefined) c.indibot = list(input.indibot, 'indibot').map((e) => ({ tf: tf(e.tf, 'indibot') }))
  if (input.footprint !== undefined) {
    c.footprint = list(input.footprint, 'footprint').map((e) => {
      const setups: Partial<Record<(typeof SETUPS)[number], boolean>> = {}
      if (e.setups !== undefined) {
        if (!isObj(e.setups)) throw new Error('footprint: setups must be an object like {"absorb": true}')
        for (const [k, v] of Object.entries(e.setups)) {
          if (!SETUPS.includes(k as (typeof SETUPS)[number])) throw new Error(`footprint: unknown setup "${k}" (use ${SETUPS.join(', ')})`)
          setups[k as (typeof SETUPS)[number]] = Boolean(v)
        }
      }
      return { tf: tf(e.tf, 'footprint'), ...(e.setups !== undefined ? { setups } : {}) }
    })
  }
  if (input.blocks !== undefined) {
    if (input.blocks === null) c.blocks = null
    else if (isObj(input.blocks)) {
      const t = tf(input.blocks.tf, 'blocks')
      if (TF_SECONDS[t] > 3600) throw new Error('blocks: the chart timeframe must be 1h or lower (the blocks are 1H / 4H)')
      c.blocks = { tf: t }
    } else throw new Error('blocks must be null or {"tf": "1h"}')
  }
  if (input.eagleSkipSpent !== undefined) c.eagleSkipSpent = Boolean(input.eagleSkipSpent)
  if (input.summary !== undefined) {
    if (input.summary === null) c.summary = null
    else if (isObj(input.summary)) {
      const time = input.summary.time ?? DEFAULT_CONFIG.summary?.time
      const zone = input.summary.timeZone ?? DEFAULT_CONFIG.summary?.timeZone
      if (typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error(`summary: time "${String(time)}" must be HH:MM (24-hour)`)
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: String(zone) })
      } catch {
        throw new Error(`summary: timeZone "${String(zone)}" is not a valid time zone (e.g. America/New_York)`)
      }
      c.summary = { time, timeZone: String(zone) }
    } else throw new Error('summary must be null or {"time": "17:55", "timeZone": "America/New_York"}')
  }
  if (input.bulbMtf !== undefined) {
    if (input.bulbMtf === null) c.bulbMtf = null
    else if (isObj(input.bulbMtf)) {
      const syms = input.bulbMtf.symbols ?? ['XAUTUSD']
      if (!Array.isArray(syms) || !syms.length) throw new Error('bulbMtf: symbols must be a non-empty list')
      for (const s of syms) if (!BOT_SYMBOLS.includes(s as BotSymbol)) throw new Error(`bulbMtf: "${String(s)}" is not one of ${BOT_SYMBOLS.join(', ')}`)
      c.bulbMtf = { symbols: [...new Set(syms as BotSymbol[])] }
    } else throw new Error('bulbMtf must be null or {"symbols": ["XAUTUSD"]}')
  }
  if (input.rzArrow !== undefined) {
    if (input.rzArrow === null) c.rzArrow = null
    else if (isObj(input.rzArrow)) {
      const syms = input.rzArrow.symbols ?? ['XAUTUSD']
      if (!Array.isArray(syms) || !syms.length) throw new Error('rzArrow: symbols must be a non-empty list')
      for (const s of syms) if (!BOT_SYMBOLS.includes(s as BotSymbol)) throw new Error(`rzArrow: "${String(s)}" is not one of ${BOT_SYMBOLS.join(', ')}`)
      const list = (key: string, def: string[], allowed: string[]): string[] => {
        const v = (input.rzArrow as Record<string, unknown>)[key] ?? def
        if (!Array.isArray(v) || !v.length) throw new Error(`rzArrow: ${key} must be a non-empty list`)
        for (const t of v) if (!allowed.includes(t as string)) throw new Error(`rzArrow: ${key} "${String(t)}" is not one of ${allowed.join(', ')}`)
        return [...new Set(v as string[])].sort((a, b) => RZ_SEC[a] - RZ_SEC[b])
      }
      const tfs = list('tfs', ['30m', '1h'], RZ_TFS)
      c.rzArrow = { symbols: [...new Set(syms as BotSymbol[])], htfs: list('htfs', ['3h', '4h'], RZ_HTFS).reverse(), tfs, exitTfs: list('exitTfs', tfs, RZ_TFS) }
    } else throw new Error('rzArrow must be null or {"symbols": ["XAUTUSD"], "htfs": ["4h", "3h"], "tfs": ["30m", "1h"]}')
  }
  return c
}

/** Timeframes the feed has native candles for, usable by the RZ + arrow alerts. */
const RZ_TFS = ['15m', '30m', '1h', '2h', '4h']
/** RZ timeframes: 3H is built from 1H candles (the feed has none). */
const RZ_HTFS = ['1h', '2h', '3h', '4h']
const RZ_SEC: Record<string, number> = { ...TF_SECONDS, '3h': 10800 }

/** Number of watchers a config will run (symbols × watcher entries), for the start-up message. */
export function countWatchers(c: BotConfig): number {
  return c.symbols.length * (c.eagle.length + c.indibot.length + c.footprint.length + (c.blocks ? 1 : 0)) + (c.bulbMtf ? c.bulbMtf.symbols.length : 0) + (c.rzArrow ? c.rzArrow.symbols.length : 0)
}
