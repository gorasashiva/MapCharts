#!/usr/bin/env node
// CandL Telegram signal bot — gold, BTC and ETH only.
//
// Watches the platform's own indicators on closed bars and posts each new signal to a private Telegram channel
// as a chart image plus a short, structured caption. The default config posts SUPER INDIBOT only:
//   • SUPER INDIBOT       EMA 11/34 crossover BUY / SELL with ATR stop and take-profits, plus the profit / loss of
//                         the previous signal (held until this one)
//   • daily summary       once a day just before gold's new session (17:55 New York): signals closed, profitable,
//                         lost, win %, points captured
// Also available when a config turns them on: Eagle Scalping pivots, Volume Footprint setups, 1H/4H blocks, and
// Bulb and arrow MTF (all four 4H / 3H / 2H / 1H bulbs, or Reversal Zones, on the same side after a 1H close).
//
//   node bot/telegramBot.mjs                      run forever (the systemd service)
//   node bot/telegramBot.mjs --dry-run --once     evaluate once, write PNG + caption files to bot/out/, send nothing
//   node bot/telegramBot.mjs --dry-run --once --asof 2026-11-18T10:00:00Z --lookback-hours 24
//                                                  replay a past moment and show what the last day would have sent
//   node bot/telegramBot.mjs --test               send one test message to the channel and exit
//   node bot/telegramBot.mjs --dry-run --summary  write the daily summary of the 24 hours up to now (or --asof)
//
// Env (the service reads /etc/candl/telegram.env):
//   TELEGRAM_BOT_TOKEN   from @BotFather        TELEGRAM_CHAT_ID   the channel id (e.g. -1001234567890)
//   TAPE_DIR             default /var/lib/candl/tape (the recorder's files, read directly for footprint data)
//   BOT_STATE            default /var/lib/candl/telegram/state.json
//   GEX_DB               default /var/lib/candl/gexindia/gex.sqlite3 (the GEX tab's snapshots, opened read-only)
//   GEX_LOG              default /var/lib/candl/telegram/gex-forward.ndjson (every GEX post, for the forward test)
// Options: --config <file>  --state <file>  --gex-db <file>  --tape-dir <dir> (override TAPE_DIR, e.g. an exported tape on a laptop)
//
// The token is never printed; every error message is scrubbed before it is logged.
import { appendFileSync, createReadStream, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { createGunzip } from 'node:zlib'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createCanvas, GlobalFonts } from '@napi-rs/canvas'
import { blockAlerts, bulbMtfAlerts, closedOnly, rzArrowAlerts, rzArrowLiveStops, eagleAlerts, FpBuilder, footprintAlerts, indibotAlerts } from '../src/bot/detect.ts'
import { rzConfirmAlerts, rzConfirmLiveStops } from '../src/bot/rzConfirmAlerts.ts'
import { rzConfirmTrades } from '../src/overlays/rzConfirmModel.ts'
import { frontSnap, gexIdeas, GEX_WINDOW_MIN, GEX_SETUPS, ideaAlert, imbalanceAlert, imbalanceStep, resultAlert, scoreIdea } from '../src/bot/gexAlerts.ts'
import { aggregateMtf } from '../src/overlays/bulbArrowMtfModel.ts'
import { drawScene, IMAGE_H, IMAGE_W } from '../src/bot/chartDraw.ts'
import { countWatchers, parseConfig } from '../src/bot/config.ts'
import { barClose, captionOnline, fmtTime } from '../src/bot/format.ts'
import { captionSummary, daySummary, summaryDue, summaryEndingAt } from '../src/bot/summary.ts'
import { emptyState, getSince, hasSent, markSent, parseState, prune, setSince } from '../src/bot/state.ts'
import { canPost } from '../src/bot/schedule.ts'
import { redact, sendMessage, sendPhoto } from '../src/bot/telegram.ts'
import { SYMBOL_INFO, TF_SECONDS } from '../src/bot/types.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REST = 'https://api.india.delta.exchange'

// ---------------------------------------------------------------- arguments ----------------------------------
const argv = process.argv.slice(2)
const flag = (n) => argv.includes(`--${n}`)
const opt = (n, d) => {
  const i = argv.indexOf(`--${n}`)
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d
}
const DRY = flag('dry-run')
const ONCE = flag('once')
const TEST = flag('test')
const SUMMARY_NOW = flag('summary')
const ASOF = opt('asof', null)
const LOOKBACK_MS = Number(opt('lookback-hours', '0')) * 3600 * 1000
const OUT_DIR = path.join(HERE, 'out')
const TAPE_DIR = opt('tape-dir', process.env.TAPE_DIR ?? '/var/lib/candl/tape')
const TOKEN = process.env.TELEGRAM_BOT_TOKEN ?? ''
const CHAT = process.env.TELEGRAM_CHAT_ID ?? ''
const creds = { token: TOKEN, chatId: CHAT }
const GEX_DB = opt('gex-db', process.env.GEX_DB ?? '/var/lib/candl/gexindia/gex.sqlite3')
const GEX_LOG = process.env.GEX_LOG ?? (DRY ? path.join(OUT_DIR, 'gex-forward-dryrun.ndjson') : '/var/lib/candl/telegram/gex-forward.ndjson')
const STATE_FILE = opt('state', process.env.BOT_STATE ?? (DRY ? path.join(OUT_DIR, 'state-dryrun.json') : '/var/lib/candl/telegram/state.json'))

const log = (...a) => console.log(new Date().toISOString(), ...a.map((x) => redact(String(x), TOKEN)))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

if (ASOF && !DRY) {
  console.error('--asof replays history, so it only works together with --dry-run (it never sends to Telegram).')
  process.exit(2)
}
if (!DRY && (!TOKEN || !CHAT)) {
  console.error('TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are not set. Run deploy/aws-ec2/telegram-setup.sh, or use --dry-run.')
  process.exit(2)
}

// ---------------------------------------------------------------- config, fonts, state --------------------------
const configPath = opt('config', path.join(HERE, 'config.json'))
const config = parseConfig(existsSync(configPath) ? JSON.parse(readFileSync(configPath, 'utf8')) : undefined)

for (const [file, family] of [['DejaVuSans.ttf', 'DejaVu Sans'], ['DejaVuSans-Bold.ttf', 'DejaVu Sans'], ['DejaVuSansMono.ttf', 'DejaVu Sans Mono'], ['DejaVuSansMono-Bold.ttf', 'DejaVu Sans Mono']]) {
  GlobalFonts.registerFromPath(path.join(HERE, 'fonts', file), family)
}

let state = emptyState()
try {
  state = parseState(existsSync(STATE_FILE) ? readFileSync(STATE_FILE, 'utf8') : null)
} catch {
  /* unreadable: start fresh */
}
function saveState() {
  mkdirSync(path.dirname(STATE_FILE), { recursive: true })
  const tmp = `${STATE_FILE}.tmp`
  writeFileSync(tmp, JSON.stringify(state))
  renameSync(tmp, STATE_FILE)
}

// ---------------------------------------------------------------- data -----------------------------------------
async function getJson(url, tries = 4) {
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(25_000) })
      if (res.status === 429) {
        await sleep(2000 * (attempt + 1))
        continue
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return await res.json()
    } catch (err) {
      if (attempt === tries - 1) throw err
      await sleep(1500 * (attempt + 1))
    }
  }
  throw new Error('no response')
}

/** Delta candles for `bars` bars ending at `endMs`, oldest first. */
async function fetchCandles(symbol, tf, bars, endMs) {
  const end = Math.floor(endMs / 1000)
  const start = end - bars * TF_SECONDS[tf]
  const params = new URLSearchParams({ resolution: tf, symbol, start: String(start), end: String(end) })
  const json = await getJson(`${REST}/v2/history/candles?${params}`)
  return (json.result ?? [])
    .map((r) => ({ time: r.time * 1000, open: r.open, high: r.high, low: r.low, close: r.close, volume: r.volume ?? 0 }))
    .sort((a, b) => a.time - b.time)
}

let warnedNoTape = false

/**
 * Footprint bars for the last `bars` closed bars, streamed straight from the recorder's daily tape files
 * (`<TAPE_DIR>/<SYMBOL>/<YYYY-MM-DD>.ndjson[.gz]`, one `[timeUs, price, qtyBase, side]` per line).
 * Prints are folded into bars as they are read, so memory stays tiny however long the file is, and the
 * recorder itself is never asked for anything (it is only read from, like `tail`).
 */
async function loadFpBars(symbol, tf, bars, now) {
  const tfMs = TF_SECONDS[tf] * 1000
  const to = Math.floor(now / tfMs) * tfMs
  const from = to - bars * tfMs
  const dir = path.join(TAPE_DIR, symbol)
  if (!existsSync(dir)) {
    if (!warnedNoTape) log(`no tape folder at ${dir}: footprint alerts are off until the recorder's files are there`)
    warnedNoTape = true
    return []
  }
  const DAY = 86_400_000
  const builder = new FpBuilder(tf, SYMBOL_INFO[symbol].rowSize, now)
  for (let d = Math.floor(from / DAY) * DAY; d <= to && !builder.done; d += DAY) {
    const plain = path.join(dir, `${new Date(d).toISOString().slice(0, 10)}.ndjson`)
    const file = existsSync(plain) ? plain : existsSync(`${plain}.gz`) ? `${plain}.gz` : null
    if (!file) continue
    const input = file.endsWith('.gz') ? createReadStream(file).pipe(createGunzip()) : createReadStream(file)
    const rl = createInterface({ input, crlfDelay: Infinity })
    try {
      for await (const line of rl) {
        if (line.length < 5) continue
        let rec
        try {
          rec = JSON.parse(line)
        } catch {
          continue // a cut-off last line
        }
        const t = rec[0] / 1000
        if (t < from) continue
        builder.add(t, rec[1], rec[2], rec[3])
        if (builder.done) break
      }
    } finally {
      rl.close()
      input.destroy()
    }
  }
  return builder.bars
}

// ---------------------------------------------------------------- rendering + sending ---------------------------
function render(alert) {
  const canvas = createCanvas(IMAGE_W, IMAGE_H)
  const ctx = canvas.getContext('2d')
  drawScene(ctx, IMAGE_W, IMAGE_H, alert.scene, { alert, timeLabel: fmtTime(barClose(alert.time, TF_SECONDS[alert.tf])) })
  return canvas.toBuffer('image/png')
}

const safeName = (k) => k.replace(/[^a-zA-Z0-9._-]+/g, '_')

const captionOf = (alert) => (config.style === 'detailed' ? alert.caption : alert.simple)

let lastSend = 0
async function deliver(alert) {
  if (alert.textOnly) {
    if (DRY) {
      mkdirSync(OUT_DIR, { recursive: true })
      const file = path.join(OUT_DIR, `${safeName(alert.key)}.txt`)
      writeFileSync(file, captionOf(alert))
      log(`[dry-run] ${alert.key}  →  ${path.relative(process.cwd(), file)}`)
      return true
    }
    const wait = 1300 - (Date.now() - lastSend)
    if (wait > 0) await sleep(wait)
    const res = await sendMessage(creds, captionOf(alert))
    lastSend = Date.now()
    if (!res.ok) {
      log(`send failed for ${alert.key}: ${res.description ?? res.status}`)
      return false
    }
    log(`sent ${alert.key}`)
    return true
  }
  const png = render(alert)
  if (DRY) {
    mkdirSync(OUT_DIR, { recursive: true })
    const base = path.join(OUT_DIR, safeName(alert.key))
    writeFileSync(`${base}.png`, png)
    writeFileSync(`${base}.txt`, captionOf(alert))
    log(`[dry-run] ${alert.key}  →  ${path.relative(process.cwd(), base)}.png`)
    return true
  }
  // stay well inside Telegram's per-chat rate limit
  const wait = 1300 - (Date.now() - lastSend)
  if (wait > 0) await sleep(wait)
  const res = await sendPhoto(creds, png, captionOf(alert))
  lastSend = Date.now()
  if (!res.ok) {
    log(`send failed for ${alert.key}: ${res.description ?? res.status}`)
    return false
  }
  log(`sent ${alert.key}`)
  return true
}

// ---------------------------------------------------------------- watchers --------------------------------------
const watchers = []
for (const symbol of config.symbols) {
  for (const e of config.eagle) watchers.push({ kind: 'eagle', symbol, tf: e.tf, mode: e.mode, skipSpent: e.skipSpent ?? config.eagleSkipSpent, id: `eagle|${symbol}|${e.tf}|${e.mode}` })
  for (const e of config.indibot) watchers.push({ kind: 'indibot', symbol, tf: e.tf, id: `indibot|${symbol}|${e.tf}` })
  for (const e of config.footprint) watchers.push({ kind: 'footprint', symbol, tf: e.tf, setups: e.setups, id: `footprint|${symbol}|${e.tf}` })
  if (config.blocks) watchers.push({ kind: 'block', symbol, tf: config.blocks.tf, id: `block|${symbol}|${config.blocks.tf}` })
}
// Bulb and arrow MTF: evaluated after every 1H close (its own symbol list, gold by default)
for (const symbol of config.bulbMtf?.symbols ?? []) watchers.push({ kind: 'bulbmtf', symbol, tf: '1h', id: `bulbmtf|${symbol}` })
// Bulb and arrow MTF RZ + arrow trades: evaluated after every close of the smallest of its timeframes
for (const symbol of config.rzArrow?.symbols ?? []) watchers.push({ kind: 'rzarrow', symbol, tf: config.rzArrow.setups[0].tf, id: `rzarrow|${symbol}` })
// Lower-timeframe RZ + arrow + candle-close confirmation with a CPR filter: evaluated after every close of its timeframe
for (const s of config.rzConfirm?.setups ?? []) watchers.push({ kind: 'rzconfirm', symbol: s.symbol, tf: s.tf, cpr: s.cpr, id: `rzconfirm|${s.symbol}|${s.tf}` })
// GEX ideas and call / put imbalance: one watcher for all its symbols, after every 1m close
if (config.gex) watchers.push({ kind: 'gex', symbol: 'ALL', tf: '1m', id: 'gex' })

const lastTrigger = new Map()
/** RZ + arrow trades still open after each watcher's last run: their stops are checked on the live price. */
const rzOpen = new Map()
/** Lower-timeframe confirmation trades still open after each watcher's last run (their stops are checked live). */
const rzcOpen = new Map()
/** 5m / label-timeframe candles the confirmation model needs: about 5 days of 5m bars, enough for the zones to settle. */
const CONF_BARS = 1500
const BAR_LOOKBACK = 720

/** Whether a signal on `symbol` that closed at a given time was posted (gold: Monday to Friday only). */
const postableFor = (symbol) => (closedAt) => canPost(symbol, closedAt, config.weekdaysOnly, config.scheduleTimezone)

// ---------------------------------------------------------------- daily summary ---------------------------------
/** Results of every SUPER INDIBOT watcher over the window, as one message. */
async function buildSummary(win, shared) {
  const days = []
  for (const w of watchers) {
    if (w.kind !== 'indibot') continue
    const key = `${w.symbol}|${w.tf}`
    // 24 hours of signals plus the EMA warm-up and the signal that opened the first trade
    const bars = Math.max(BAR_LOOKBACK, Math.ceil((30 * 3600) / TF_SECONDS[w.tf]) + 300)
    if (!shared.has(key) || shared.get(key).length < bars) shared.set(key, await fetchCandles(w.symbol, w.tf, bars, win.to))
    const closed = closedOnly(shared.get(key), w.tf, win.to)
    days.push(daySummary(w.symbol, w.tf, closed, win.from, win.to, postableFor(w.symbol)))
  }
  return days.length ? captionSummary(days, win.from, win.to) : null
}

async function sendSummary(win, shared) {
  const text = await buildSummary(win, shared)
  if (!text) return true
  if (DRY) {
    mkdirSync(OUT_DIR, { recursive: true })
    const file = path.join(OUT_DIR, `${safeName(win.key)}.txt`)
    writeFileSync(file, text)
    log(`[dry-run] daily summary  →  ${path.relative(process.cwd(), file)}`)
    return true
  }
  const res = await sendMessage(creds, text)
  if (!res.ok) {
    log(`summary send failed: ${res.description ?? res.status}`)
    return false
  }
  log(`sent ${win.key}`)
  return true
}

async function maybeSummary(now, shared) {
  if (!config.summary) return
  const win = summaryDue(now, config.summary)
  if (!win || hasSent(state, win.key)) return
  try {
    if (await sendSummary(win, shared)) {
      markSent(state, win.key, now)
      saveState()
    }
  } catch (err) {
    log(`summary failed: ${err?.message ?? err}`)
  }
}

// ---------------------------------------------------------------- GEX alerts -----------------------------------
/** The GEX tab's symbol for a bot symbol (XAUTUSD → XAUT). */
const gexSym = (symbol) => symbol.replace(/USD$/, '')
let gexDb = null
async function gexRows(symbol, fromMs, toMs) {
  if (!gexDb) {
    const { DatabaseSync } = await import('node:sqlite')
    gexDb = new DatabaseSync(GEX_DB, { readOnly: true })
  }
  return gexDb
    .prepare('select expiry, ts, spot, call_gex as callGex, put_gex as putGex, net_gex as net, hvl, cr, ps from snapshots where symbol = ? and ts > ? and ts <= ? order by ts')
    .all(gexSym(symbol), fromMs / 1000, toMs / 1000)
    .map((r) => ({ ...r, ts: Math.round(r.ts * 1000) }))
}
function gexLog(rec) {
  try {
    mkdirSync(path.dirname(GEX_LOG), { recursive: true })
    appendFileSync(GEX_LOG, `${JSON.stringify({ ...rec, loggedAt: new Date().toISOString() })}\n`)
  } catch (err) {
    log(`gex log write failed: ${err?.message ?? err}`)
  }
}
/** Ideas waiting for their 60-minute result (restored from the forward-test log after a restart). */
const gexOpen = new Map()
function restoreGexOpen(now) {
  if (!existsSync(GEX_LOG)) return
  const done = new Set()
  const ideas = []
  for (const line of readFileSync(GEX_LOG, 'utf8').split('\n')) {
    if (!line) continue
    try {
      const r = JSON.parse(line)
      if (r.type === 'result') done.add(r.key)
      else if (r.type === 'idea' && now - r.barTime < 6 * 3600_000) ideas.push(r)
    } catch {
      /* skip a broken line */
    }
  }
  for (const r of ideas) {
    const setup = GEX_SETUPS.find((s) => s.symbol === r.symbol && s.id === r.setup)
    if (setup && !done.has(r.key)) gexOpen.set(r.key, { ...r, setup })
  }
}

async function runGex(now) {
  const out = []
  const ideaSyms = new Set(config.gex.ideas)
  for (const symbol of new Set([...config.gex.ideas, ...config.gex.imbalance])) {
    try {
      if (ideaSyms.has(symbol)) {
        const bars = closedOnly(await fetchCandles(symbol, '1m', Math.max(90, Math.ceil(LOOKBACK_MS / 60_000) + 20), now), '1m', now)
        const bars5 = closedOnly(await fetchCandles(symbol, '5m', 300, now), '5m', now)
        if (bars.length > 2) {
          const lastBar = bars[bars.length - 1].time
          const sinceKey = `gex|${symbol}`
          const since = getSince(state, sinceKey) ?? (LOOKBACK_MS > 0 ? lastBar - LOOKBACK_MS : lastBar)
          const rows = await gexRows(symbol, Math.max(since, bars[0].time) - 12 * 60_000, now)
          const hitPrefix = `gexhit|${symbol}|`
          const lastHit = {}
          for (const [k, v] of Object.entries(state.since)) if (k.startsWith(hitPrefix)) lastHit[k.slice(hitPrefix.length)] = v
          const ideas = gexIdeas(symbol, bars, bars5, (closeMs) => frontSnap(rows, closeMs), since, lastHit)
          for (const [k, v] of Object.entries(lastHit)) state.since[hitPrefix + k] = v
          setSince(state, sinceKey, lastBar)
          for (const i of ideas) {
            gexOpen.set(i.key, { ...i, iso: new Date(i.barTime).toISOString() })
            const a = ideaAlert(i)
            a.logRecord = { type: 'idea', key: i.key, symbol, setup: i.setup.id, barTime: i.barTime, iso: new Date(i.barTime).toISOString(), entry: i.entry, level: i.level, levelName: i.setup.level, atr: i.atr, stop: i.stop, target: i.target, net: i.net, expiry: i.expiry }
            out.push(a)
          }
        }
      }
      if (config.gex.imbalance.includes(symbol)) {
        const s = frontSnap(await gexRows(symbol, now - 12 * 60_000, now), now)
        if (s) {
          const k = `gexImb|${symbol}|`
          const prev = { armed: state.since[`${k}armed`] ?? 0, lastCalls: state.since[`${k}calls`] ?? -Infinity, lastPuts: state.since[`${k}puts`] ?? -Infinity }
          const step = imbalanceStep(prev, s, now)
          state.since[`${k}armed`] = step.state.armed
          if (Number.isFinite(step.state.lastCalls)) state.since[`${k}calls`] = step.state.lastCalls
          if (Number.isFinite(step.state.lastPuts)) state.since[`${k}puts`] = step.state.lastPuts
          if (step.fire) {
            const a = imbalanceAlert(symbol, step.fire, step.ratio, s, now)
            a.logRecord = { type: 'imbalance', key: a.key, symbol, side: step.fire === 1 ? 'calls' : 'puts', ratio: step.ratio, t: now, iso: new Date(now).toISOString(), spot: s.spot, callGex: s.callGex, putGex: s.putGex, cr: s.cr, hvl: s.hvl, ps: s.ps, expiry: s.expiry }
            out.push(a)
          }
        }
      }
    } catch (err) {
      log(`gex ${symbol} failed: ${err?.message ?? err}`)
    }
  }
  // 60-minute results (first touch of 1 ATR target / stop), once the window has closed
  for (const [key, i] of gexOpen) {
    const end = i.barTime + (GEX_WINDOW_MIN + 1) * 60_000
    if (now < end + 5_000) continue
    try {
      const bars = closedOnly(await fetchCandles(i.symbol, '1m', GEX_WINDOW_MIN + 5, end), '1m', end)
      const r = scoreIdea(i, bars)
      if (!r.complete && now - end < 15 * 60_000) continue // candles not in yet: try again next minute
      gexOpen.delete(key)
      const a = resultAlert(i, r, end)
      a.logRecord = { type: 'result', key, symbol: i.symbol, setup: i.setup.id, result: r.result, exit: r.exit, pts: i.entry - r.exit, atr: i.atr, barTime: i.barTime }
      out.push(a)
    } catch (err) {
      log(`gex result ${key} failed: ${err?.message ?? err}`)
    }
  }
  return out
}

async function runWatcher(w, now, shared) {
  if (w.kind === 'gex') return runGex(now)
  let alerts = []
  let barTime // newest bar time handled by this run
  if (w.kind === 'rzconfirm') {
    // 5m candles for the stop, the label timeframe for the RZ + arrow + close, 1H for the CPR levels
    const fineBars = closedOnly(await fetchCandles(w.symbol, '5m', CONF_BARS, now), '5m', now)
    const labelBars = closedOnly(await fetchCandles(w.symbol, w.tf, CONF_BARS, now), w.tf, now)
    const h1 = closedOnly(await fetchCandles(w.symbol, '1h', 720, now), '1h', now)
    if (labelBars.length < 50 || fineBars.length < 50) return []
    barTime = labelBars[labelBars.length - 1].time
    const trades = rzConfirmTrades({ name: w.tf, tfMs: TF_SECONDS[w.tf] * 1000, bars: labelBars }, { name: '5m', tfMs: 300_000, bars: fineBars }, h1, w.cpr)
    const since = getSince(state, w.id) ?? (LOOKBACK_MS > 0 ? barTime - LOOKBACK_MS : barTime)
    rzcOpen.set(w.id, { symbol: w.symbol, tf: w.tf, open: trades.filter((t) => t.exitT === null) })
    alerts = rzConfirmAlerts(w.symbol, w.tf, trades, since)
    setSince(state, w.id, barTime)
    return alerts
  }
  if (w.kind === 'rzarrow') {
    // each timeframe from the feed's own closed candles; 3H is built from closed 1H candles (the feed has no 3H)
    const label = (tf) => (tf.endsWith('h') ? tf.toUpperCase() : tf)
    const closed = async (tf) => {
      const native = tf === '3h' ? '1h' : tf
      const key = `${w.symbol}|${native}`
      if (!shared.has(key)) shared.set(key, await fetchCandles(w.symbol, native, tf === '3h' ? 3 * BAR_LOOKBACK / 2 : BAR_LOOKBACK, now))
      const bars = closedOnly(shared.get(key), native, now)
      if (tf !== '3h') return { name: label(tf), tfMs: TF_SECONDS[tf] * 1000, bars }
      const end = bars.length ? bars[bars.length - 1].time + 3_600_000 : 0
      return { name: '3H', tfMs: 3 * 3_600_000, bars: aggregateMtf(bars, 180).filter((b) => b.time + 3 * 3_600_000 <= end) }
    }
    const setups = config.rzArrow.setups
    const all = new Map()
    for (const tf of new Set(setups.flatMap((u) => [...u.htfs, u.tf, u.exitTf]))) all.set(tf, await closed(tf))
    const fine = all.get(setups[0].tf) // the smallest arrow timeframe: zones are read at each of its closes
    if (fine.bars.length < 50) return []
    barTime = fine.bars[fine.bars.length - 1].time
    const since = getSince(state, w.id) ?? (LOOKBACK_MS > 0 ? barTime - LOOKBACK_MS : barTime)
    const open = []
    alerts = setups.flatMap((u) => rzArrowAlerts(w.symbol, u.htfs.map((t) => all.get(t)), [all.get(u.tf)], [all.get(u.exitTf)], fine, since + fine.tfMs, open, u.rearm))
    rzOpen.set(w.id, { symbol: w.symbol, tf: setups[0].tf, open })
    setSince(state, w.id, barTime)
    return alerts
  }
  if (w.kind === 'bulbmtf') {
    // each timeframe from its own candles: the feed's 1H / 2H / 4H, and 3H built from 1H (the feed has no 3H)
    const get = async (tf) => {
      const key = `${w.symbol}|${tf}`
      if (!shared.has(key)) shared.set(key, await fetchCandles(w.symbol, tf, BAR_LOOKBACK, now))
      return shared.get(key)
    }
    const base = closedOnly(await get('1h'), '1h', now)
    if (base.length < 3) return []
    const [h2, h4] = [await get('2h'), await get('4h')]
    const slots = [
      { name: '4H', tfMs: 4 * 3_600_000, bars: h4 },
      { name: '3H', tfMs: 3 * 3_600_000, bars: aggregateMtf(base, 180) },
      { name: '2H', tfMs: 2 * 3_600_000, bars: h2 },
      { name: '1H', tfMs: 3_600_000, bars: base },
    ]
    barTime = base[base.length - 1].time
    const since = getSince(state, w.id) ?? (LOOKBACK_MS > 0 ? barTime - LOOKBACK_MS : barTime)
    alerts = bulbMtfAlerts(w.symbol, base, slots, since)
    setSince(state, w.id, barTime)
    return alerts
  }
  if (w.kind === 'footprint') {
    // the setups need about 60 bars of context (swing, trend EMA, 20-bar averages): 100 is comfortable
    const fp = await loadFpBars(w.symbol, w.tf, 100, now)
    if (DRY) log(`[dry-run] footprint data ${w.symbol} ${w.tf}: ${fp.length} bars${fp.length ? ` ${new Date(fp[0].time).toISOString().slice(0, 16)}Z → ${new Date(fp[fp.length - 1].time).toISOString().slice(0, 16)}Z` : ''}`)
    if (!fp.length) return []
    barTime = fp[fp.length - 1].time
    const since = getSince(state, w.id) ?? (LOOKBACK_MS > 0 ? barTime - LOOKBACK_MS : barTime)
    alerts = footprintAlerts(w.symbol, w.tf, fp, since, w.setups)
  } else {
    const key = `${w.symbol}|${w.tf}`
    if (!shared.has(key)) shared.set(key, await fetchCandles(w.symbol, w.tf, BAR_LOOKBACK, now))
    const candles = shared.get(key)
    if (!candles.length) return []
    if (w.kind === 'block') {
      barTime = candles[candles.length - 1].time
      const since = getSince(state, w.id) ?? (LOOKBACK_MS > 0 ? barTime - LOOKBACK_MS : barTime)
      alerts = blockAlerts(w.symbol, w.tf, candles, since)
    } else {
      const closed = closedOnly(candles, w.tf, now)
      if (!closed.length) return []
      barTime = closed[closed.length - 1].time
      const since = getSince(state, w.id) ?? (LOOKBACK_MS > 0 ? barTime - LOOKBACK_MS : barTime)
      alerts = w.kind === 'indibot' ? indibotAlerts(w.symbol, w.tf, closed, since, postableFor(w.symbol)) : eagleAlerts(w.symbol, w.tf, closed, w.mode, since, w.skipSpent)
    }
  }
  setSince(state, w.id, barTime)
  return alerts
}

async function cycle(now) {
  const shared = new Map()
  const pending = []
  for (const w of watchers) {
    const tfMs = TF_SECONDS[w.tf] * 1000
    // evaluate a few seconds after each bar boundary, once per boundary
    const trigger = Math.floor((now - 4000) / tfMs)
    if (!ONCE && lastTrigger.get(w.id) === trigger) continue
    lastTrigger.set(w.id, trigger)
    try {
      pending.push(...(await runWatcher(w, now, shared)))
    } catch (err) {
      log(`watcher ${w.id} failed: ${err?.message ?? err}`)
    }
  }
  // RZ + arrow stops: on every poll, as soon as the live price reaches them (not only at the candle close)
  for (const [id, o] of rzOpen) {
    const waiting = o.open.filter((t) => !hasSent(state, `${t.key}|exit`) && hasSent(state, t.key))
    if (!waiting.length) continue
    try {
      const live = await fetchCandles(o.symbol, o.tf, 3, now)
      pending.push(...rzArrowLiveStops(waiting, live[live.length - 1], now))
    } catch (err) {
      log(`live stop check ${id} failed: ${err?.message ?? err}`)
    }
  }
  // lower-timeframe confirmation trades: stop on the live 5m price, once their entry has been posted and the exit is not
  for (const [id, o] of rzcOpen) {
    const waiting = o.open.filter((t) => hasSent(state, `rzc|${o.symbol}|${o.tf}|${t.side}|${t.entryT}`) && !hasSent(state, `rzc|${o.symbol}|${o.tf}|${t.side}|${t.entryT}|exit`))
    if (!waiting.length) continue
    try {
      const live = await fetchCandles(o.symbol, '5m', 3, now)
      pending.push(...rzConfirmLiveStops(o.symbol, o.tf, waiting, live[live.length - 1], now))
    } catch (err) {
      log(`live stop check ${id} failed: ${err?.message ?? err}`)
    }
  }
  pending.sort((a, b) => a.time - b.time)
  for (const a of pending) {
    if (hasSent(state, a.key)) continue
    if (a.requires && !hasSent(state, a.requires)) {
      log(`skipped (its entry was not posted): ${a.key}`)
      continue
    }
    // outside a symbol's posting days (gold at weekends) the signal is dropped, not saved up for Monday
    if (!canPost(a.symbol, now, config.weekdaysOnly, config.scheduleTimezone)) {
      log(`skipped (${a.symbol} is posted Monday to Friday only): ${a.key}`)
      continue
    }
    if (await deliver(a)) {
      markSent(state, a.key, now)
      if (a.logRecord) gexLog(a.logRecord)
    }
    saveState()
  }
  await maybeSummary(now, shared)
  prune(state, now)
  saveState()
  return pending.length
}

// ---------------------------------------------------------------- main -----------------------------------------
async function main() {
  if (TEST) {
    const res = await sendMessage(creds, '✅ <b>CandL signal bot</b> — test message. If you can read this, Telegram is connected.')
    log(res.ok ? 'test message sent' : `test failed: ${res.description ?? res.status}`)
    process.exit(res.ok ? 0 : 1)
  }
  log(`bot starting: ${config.symbols.join(', ')} · ${watchers.length} watchers${DRY ? ' · DRY RUN (nothing is sent)' : ''}${ASOF ? ` · as of ${ASOF}` : ''}`)
  if (!DRY && !hasSent(state, '__online__')) {
    const kinds = [config.indibot.length && 'SUPER INDIBOT', config.eagle.length && 'Eagle Scalping', config.footprint.length && 'Volume Footprint', config.blocks && '1H/4H blocks', config.bulbMtf && 'Bulb MTF 4-TF alignment', config.rzArrow && `Bulb and arrow RZ trades (${config.rzArrow.setups.map((u) => `${u.htfs.join('/')} RZ → ${u.tf} arrow`).join(', ')})`, config.gex && 'GEX ideas + call/put imbalance'].filter(Boolean)
    const r = await sendMessage(creds, captionOnline(config.symbols, countWatchers(config), kinds))
    if (r.ok) {
      markSent(state, '__online__', Date.now())
      saveState()
    } else log(`could not post the start-up message: ${r.description ?? r.status}`)
  }
  if (SUMMARY_NOW) {
    const ok = await sendSummary(summaryEndingAt(ASOF ? Date.parse(ASOF) : Date.now()), new Map())
    process.exit(ok ? 0 : 1)
  }
  if (config.gex) restoreGexOpen(ASOF ? Date.parse(ASOF) : Date.now())
  if (ONCE) {
    const n = await cycle(ASOF ? Date.parse(ASOF) : Date.now())
    log(`done: ${n} alert${n === 1 ? '' : 's'} found`)
    return
  }
  let stop = false
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { stop = true })
  while (!stop) {
    try {
      await cycle(Date.now())
    } catch (err) {
      log(`cycle failed: ${err?.message ?? err}`)
    }
    for (let i = 0; i < config.pollSec && !stop; i++) await sleep(1000)
  }
  saveState()
  log('bot stopped')
}

main().catch((err) => {
  console.error(redact(String(err?.stack ?? err), TOKEN))
  process.exit(1)
})
