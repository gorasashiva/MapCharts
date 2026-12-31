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
  if (input.rzConfirm !== undefined) {
    if (input.rzConfirm === null) c.rzConfirm = null
    else if (isObj(input.rzConfirm) && Array.isArray(input.rzConfirm.setups)) {
      const cprs = ['none', 'daily', 'weekly', 'either']
      const setups = (input.rzConfirm.setups as any[]).map((s, i) => {
        if (!isObj(s) || !BOT_SYMBOLS.includes(s.symbol as BotSymbol)) throw new Error(`rzConfirm: setups[${i}].symbol must be one of ${BOT_SYMBOLS.join(', ')}`)
        if (s.tf !== '5m' && s.tf !== '15m') throw new Error(`rzConfirm: setups[${i}].tf must be 5m or 15m`)
        if (!cprs.includes(String(s.cpr))) throw new Error(`rzConfirm: setups[${i}].cpr must be one of ${cprs.join(', ')}`)
        return { symbol: s.symbol as BotSymbol, tf: s.tf as '5m' | '15m', cpr: s.cpr as 'none' | 'daily' | 'weekly' | 'either' }
      })
      c.rzConfirm = { setups }
    } else throw new Error('rzConfirm must be null or {"setups": [{"symbol": "BTCUSD", "tf": "5m", "cpr": "weekly"}]}')
  }
  if (input.bigTrades !== undefined) {
    if (input.bigTrades === null) c.bigTrades = null
    else if (isObj(input.bigTrades)) {
      const syms = input.bigTrades.symbols ?? ['XAUTUSD']
      if (!Array.isArray(syms) || !syms.length) throw new Error('bigTrades: symbols must be a non-empty list')
      for (const s of syms) if (!BOT_SYMBOLS.includes(s as BotSymbol)) throw new Error(`bigTrades: "${String(s)}" is not one of ${BOT_SYMBOLS.join(', ')}`)
      const tfs = input.bigTrades.tfs ?? ['1m', '3m', '5m']
      if (!Array.isArray(tfs) || !tfs.length) throw new Error('bigTrades: tfs must be a non-empty list')
      for (const t of tfs) if (!BIG_TFS.includes(t as string)) throw new Error(`bigTrades: timeframe "${String(t)}" is not one of ${BIG_TFS.join(', ')}`)
      const minVolume = Number(input.bigTrades.minVolume ?? 100)
      if (!(minVolume > 0)) throw new Error('bigTrades: minVolume must be a number above 0')
      c.bigTrades = { symbols: [...new Set(syms as BotSymbol[])], tfs: [...new Set(tfs as string[])].sort((x, y) => TF_SECONDS[x] - TF_SECONDS[y]), minVolume }
    } else throw new Error('bigTrades must be null or {"symbols": ["XAUTUSD"], "tfs": ["1m", "3m", "5m"], "minVolume": 100}')
  }
  if (input.rzArrow !== undefined) {
    if (input.rzArrow === null) c.rzArrow = null
    else if (isObj(input.rzArrow)) {
      const syms = input.rzArrow.symbols ?? ['XAUTUSD']
      if (!Array.isArray(syms) || !syms.length) throw new Error('rzArrow: symbols must be a non-empty list')
      for (const s of syms) if (!BOT_SYMBOLS.includes(s as BotSymbol)) throw new Error(`rzArrow: "${String(s)}" is not one of ${BOT_SYMBOLS.join(', ')}`)
      const sortTfs = (v: string[]): string[] => [...new Set(v)].sort((x, y) => RZ_SEC[x] - RZ_SEC[y])
      const raw = input.rzArrow.setups ?? RZ_DEFAULT_SETUPS
      if (!Array.isArray(raw) || !raw.length) throw new Error('rzArrow: setups must be a non-empty list')
      const setups = raw.map((u, i) => {
        if (!isObj(u)) throw new Error(`rzArrow: setups[${i}] must be {"htfs": [...], "tf": "30m"}`)
        const htfs = u.htfs
        if (!Array.isArray(htfs) || !htfs.length) throw new Error(`rzArrow: setups[${i}].htfs must be a non-empty list`)
        for (const t of htfs) if (!RZ_HTFS.includes(t as string)) throw new Error(`rzArrow: setups[${i}] RZ timeframe "${String(t)}" is not one of ${RZ_HTFS.join(', ')}`)
        const tf = u.tf
        if (!RZ_TFS.includes(tf as string)) throw new Error(`rzArrow: setups[${i}] arrow timeframe "${String(tf)}" is not one of ${RZ_TFS.join(', ')}`)
        const exitTf = u.exitTf ?? tf
        if (!RZ_TFS.includes(exitTf as string)) throw new Error(`rzArrow: setups[${i}] exit timeframe "${String(exitTf)}" is not one of ${RZ_TFS.join(', ')}`)
        return { htfs: sortTfs(htfs as string[]).reverse(), tf: tf as string, exitTf: exitTf as string, rearm: u.rearm === true }
      })
      if (new Set(setups.map((u) => u.tf)).size !== setups.length) throw new Error('rzArrow: each setup needs its own arrow timeframe')
      setups.sort((x, y) => RZ_SEC[x.tf] - RZ_SEC[y.tf])
      c.rzArrow = { symbols: [...new Set(syms as BotSymbol[])], setups }
    } else throw new Error('rzArrow must be null or {"symbols": ["XAUTUSD"], "setups": [{"htfs": ["2h", "1h"], "tf": "30m"}, {"htfs": ["4h", "3h"], "tf": "1h"}]}')
  }
  if (input.fire !== undefined) {
    if (input.fire === null) c.fire = null
    else if (isObj(input.fire)) {
      const syms = input.fire.symbols ?? ['XAUTUSD']
      if (!Array.isArray(syms) || !syms.length) throw new Error('fire: symbols must be a non-empty list')
      for (const s of syms) if (!BOT_SYMBOLS.includes(s as BotSymbol)) throw new Error(`fire: "${String(s)}" is not one of ${BOT_SYMBOLS.join(', ')}`)
      const chart = tf(input.fire.tf ?? '5m', 'fire')
      const calc = tf(input.fire.calcTf ?? '15m', 'fire')
      if (TF_SECONDS[calc] < TF_SECONDS[chart] || TF_SECONDS[calc] % TF_SECONDS[chart] !== 0) throw new Error('fire: calcTf must be the chart timeframe or a whole multiple of it')
      c.fire = { symbols: [...new Set(syms as BotSymbol[])], tf: chart, calcTf: calc }
    } else throw new Error('fire must be null or {"symbols": ["XAUTUSD"], "tf": "5m", "calcTf": "15m"}')
  }
  return c
}

/** Candle timeframes the big-trade alerts can report on. */
const BIG_TFS = ['1m', '3m', '5m', '15m']
/** Timeframes the feed has native candles for, usable by the RZ + arrow alerts. */
const RZ_TFS = ['15m', '30m', '1h', '2h', '4h']
/** RZ timeframes: 3H is built from 1H candles (the feed has none). */
const RZ_HTFS = ['15m', '30m', '1h', '2h', '3h', '4h']
/** Default pairings: 1H / 2H RZ with 30m arrows and exits; 4H / 3H / 1H RZ with 1H arrows and exits; 4H RZ with 4H arrows and exits. `rearm` = a zone may trade again after a bulb exit once its label moved (opt-in; the 30m pairing stays off). */
const RZ_DEFAULT_SETUPS = [
  { htfs: ['2h', '1h'], tf: '30m', exitTf: '30m', rearm: false },
  { htfs: ['4h', '3h', '1h'], tf: '1h', exitTf: '1h', rearm: true },
  { htfs: ['4h'], tf: '4h', exitTf: '4h', rearm: true },
]
const RZ_SEC: Record<string, number> = { ...TF_SECONDS, '3h': 10800 }

/** Number of watchers a config will run (symbols × watcher entries), for the start-up message. */
export function countWatchers(c: BotConfig): number {
  return c.symbols.length * (c.eagle.length + c.indibot.length + c.footprint.length + (c.blocks ? 1 : 0)) + (c.bulbMtf ? c.bulbMtf.symbols.length : 0) + (c.rzArrow ? c.rzArrow.symbols.length : 0) + (c.rzConfirm ? c.rzConfirm.setups.length : 0) + (c.bigTrades ? c.bigTrades.symbols.length * c.bigTrades.tfs.length : 0) + (c.fire ? c.fire.symbols.length : 0)
}
