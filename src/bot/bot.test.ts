import { describe, expect, it } from 'vitest'
import type { Candle } from '../core/types'
import { CAPTION_LIMIT, captionBlock, captionEagle, captionFootprint, captionIndibot, clipCaption, esc, fmtDiff, fmtPrice, planLines, simpleBlock, simpleEagle, simpleFootprint, simpleIndibot } from './format'
import { blockAlerts, buildFpBars, closedOnly, eagleAlerts, FpBuilder, footprintAlerts, indibotAlerts, type Print } from './detect'
import { redact, sendMessage, sendPhoto } from './telegram'
import { emptyState, getSince, hasSent, markSent, parseState, prune, setSince } from './state'
import { countWatchers, parseConfig } from './config'
import { canPost, weekdayIn } from './schedule'
import { DEFAULT_CONFIG } from './types'
import { captionSummary, daySummary, indibotSignals, summaryDue, totals, zonedToUtc } from './summary'

const MIN = 60_000

// The project has no Node type definitions (it is browser code), so this guard reaches Node through globalThis.
const proc = (globalThis as unknown as { process: { versions: { node: string }; execPath: string; cwd: () => string } }).process
type Spawn = (cmd: string, args: string[], o: { cwd: string; encoding: string }) => { status: number | null; stdout: string; stderr: string }

describe('server runtime', () => {
  const [major, minor] = proc.versions.node.split('.').map(Number)
  const canStrip = major > 22 || (major === 22 && minor >= 18)

  // The service runs these files with plain Node (no bundler), whose TypeScript mode only erases types. Syntax
  // that needs real compilation (parameter properties, enums) or an import without a .ts extension passes tsc and
  // vitest but crashes there, so load every module the way the server does.
  it.runIf(canStrip)('every bot module loads under Node\'s own TypeScript stripping', async () => {
    const { spawnSync } = (await import('node:child_process' as string)) as { spawnSync: Spawn }
    const mods = ['types', 'format', 'detect', 'telegram', 'state', 'config', 'chartDraw', 'summary']
    const script = `${mods.map((m) => `await import('./src/bot/${m}.ts')`).join('\n')}\nconsole.log('loaded')`
    const r = spawnSync(proc.execPath, ['--input-type=module', '-e', script], { cwd: proc.cwd(), encoding: 'utf8' })
    expect(r.stderr).not.toContain('ERR_')
    expect(r.stdout.trim()).toBe('loaded')
    expect(r.status).toBe(0)
  })
})

/** Deterministic wavy series (several EMA crossovers) of candles starting at a round time. */
function wave(n: number, tfMin: number, start = Date.UTC(2026, 0, 5)): Candle[] {
  let seed = 11
  const rnd = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  const out: Candle[] = []
  let prev = 100
  for (let i = 0; i < n; i++) {
    const close = 100 + 9 * Math.sin(i / 35) + (rnd() - 0.5) * 1.2
    const open = prev
    out.push({ time: start + i * tfMin * MIN, open, high: Math.max(open, close) + rnd() * 0.5, low: Math.min(open, close) - rnd() * 0.5, close, volume: 1 + rnd() })
    prev = close
  }
  return out
}

describe('format', () => {
  it('prices use each market\'s decimals; differences use a true minus sign', () => {
    expect(fmtPrice('XAUTUSD', 4123.5)).toBe('4,123.50')
    expect(fmtPrice('BTCUSD', 64570)).toBe('64,570.0')
    expect(fmtDiff('XAUTUSD', -25.3)).toBe('−25.30')
    expect(fmtDiff('ETHUSD', 12)).toBe('+12.00')
  })

  it('escapes HTML so a symbol or reason can never break the message', () => {
    expect(esc('a<b & c>d')).toBe('a&lt;b &amp; c&gt;d')
  })

  it('plan lines list entry, stop, each target in R, and the 1R size', () => {
    const t = planLines('XAUTUSD', { side: 1, entry: 100, stop: 90, targets: [110, 120] })
    expect(t[0]).toContain('100.00')
    expect(t[1]).toContain('90.00')
    expect(t[1]).toContain('−10.00')
    expect(t[2]).toContain('TP1')
    expect(t[2]).toContain('1R')
    expect(t[3]).toContain('2R')
    expect(t[t.length - 1]).toContain('10.00')
  })

  it('a single target is labelled Target, not TP1', () => {
    expect(planLines('BTCUSD', { side: -1, entry: 100, stop: 110, targets: [80] }).join('\n')).toContain('Target')
  })

  it('every caption stays within Telegram\'s limit and clipping never splits a tag', () => {
    const plan = { side: 1 as const, entry: 4123.5, stop: 4098.2, targets: [1, 2, 3, 4, 5].map((k) => 4123.5 + k * 25.3) }
    const caps = [
      captionIndibot({ symbol: 'XAUTUSD', tf: '15m', closedAt: Date.UTC(2026, 11, 6, 16), plan }),
      captionEagle({ symbol: 'ETHUSD', tf: '1h', mode: 'Day', confirmedAt: 0, pivotTime: 0, barsSincePivot: 50, plan, now: 4130, rNow: 0.3, reached: 2 }),
      captionFootprint({ symbol: 'BTCUSD', tf: '5m', closedAt: 0, setupLabel: 'Absorption at extreme', why: 'Selling absorbed', plan: { ...plan, targets: [4200] }, limit: false, zone: [4090, 4110] }),
      captionBlock({ symbol: 'XAUTUSD', tf: '1h', side: 'high', formedAt: 0, top: 4130, bottom: 4128, lowTfLevel: 4129, highTfLevel: 4129.5, price: 4100, other: { side: 'low', top: 4000, bottom: 3999 } }),
    ]
    for (const c of caps) expect(c.length).toBeLessThanOrEqual(CAPTION_LIMIT)
    const long = `${'x'.repeat(1015)}<b>bold text</b>`
    const cut = clipCaption(long)
    expect(cut.length).toBeLessThanOrEqual(CAPTION_LIMIT)
    expect(cut.endsWith('…')).toBe(true)
    expect(cut.lastIndexOf('<')).toBeLessThanOrEqual(cut.lastIndexOf('>'))
  })

  it('Eagle says Fresh when no target is reached and Late when one already is', () => {
    const plan = { side: -1 as const, entry: 100, stop: 110, targets: [90, 80] }
    const base = { symbol: 'BTCUSD' as const, tf: '15m', mode: 'Scalping', confirmedAt: 0, pivotTime: 0, barsSincePivot: 30, plan, now: 99, rNow: 0.1 }
    expect(captionEagle({ ...base, reached: 0 })).toContain('Fresh')
    const late = captionEagle({ ...base, reached: 2, rNow: 1.5 })
    expect(late).toContain('Late')
    expect(late).toContain('TP1–TP2')
  })
})

describe('plain-language captions', () => {
  const plan = { side: 1 as const, entry: 4123.5, stop: 4098.2, targets: [1, 2, 3, 4, 5].map((k) => 4123.5 + k * 25.3) }
  const eagle = { symbol: 'XAUTUSD' as const, tf: '15m', mode: 'Scalping', confirmedAt: 0, pivotTime: 0, barsSincePivot: 30, plan, now: 4130, rNow: 0.2, reached: 0 }

  it('say what to do, the stop and the targets, shorter than the detailed version and without jargon', () => {
    const detailed = captionIndibot({ symbol: 'XAUTUSD', tf: '15m', closedAt: 0, plan })
    const s = simpleIndibot({ symbol: 'XAUTUSD', tf: '15m', closedAt: 0, plan })
    expect(s).toContain('BUY GOLD')
    expect(s).toContain('Buy near')
    expect(s).toContain('Stop loss')
    expect(s).toContain('4,123.50')
    expect(s).toContain('4,098.20')
    expect(s).toContain('(+2 more)') // 5 targets: the first 3 are shown, the rest summarised
    expect(s.length).toBeLessThan(detailed.length)
    for (const jargon of ['1R', 'Entry (', 'bar close', 'EMA 11']) expect(s).not.toContain(jargon)
  })

  it('Eagle: fresh signals say price is near the entry, late ones tell you not to chase', () => {
    expect(simpleEagle({ ...eagle, reached: 0 })).toContain('still close to the entry')
    const late = simpleEagle({ ...eagle, reached: 2 })
    expect(late).toContain('wait for a pullback')
    expect(simpleEagle({ ...eagle, plan: { ...plan, side: -1, stop: 4150, targets: [4100] } })).toContain('SELL GOLD')
  })

  it('footprint and block posts explain themselves in one sentence', () => {
    const fp = { symbol: 'BTCUSD' as const, tf: '5m', closedAt: 0, why: 'x', plan: { ...plan, targets: [4200] }, limit: false, zone: [1, 2] as [number, number] }
    expect(simpleFootprint({ ...fp, setupLabel: 'Absorption at extreme' })).toContain('absorbed')
    expect(simpleFootprint({ ...fp, setupLabel: 'Trapped traders' })).toContain('trapped')
    const b = simpleBlock({ symbol: 'XAUTUSD', tf: '1h', side: 'low', formedAt: 0, top: 3763.22, bottom: 3762.27, lowTfLevel: 3763.1, highTfLevel: 3762.4, price: 3771.41 })
    expect(b).toContain('support zone')
    expect(b).toContain('8.19 above')
    for (const c of [simpleIndibot({ symbol: 'ETHUSD', tf: '1h', closedAt: 0, plan }), simpleEagle(eagle), b]) expect(c.length).toBeLessThanOrEqual(CAPTION_LIMIT)
  })

  it('every alert carries both versions, and the config picks the style (simple by default)', () => {
    const a = indibotAlerts('XAUTUSD', '15m', wave(1500, 15), 0)[0]
    expect(a.simple).toContain('Stop loss')
    expect(a.caption).toContain('SUPER INDIBOT')
    expect(parseConfig(undefined).style).toBe('simple')
    expect(parseConfig({ style: 'detailed' }).style).toBe('detailed')
    expect(() => parseConfig({ style: 'fancy' })).toThrow(/style/)
  })
})

describe('posting schedule', () => {
  const IST = 'Asia/Kolkata'
  const at = (iso: string): number => Date.parse(iso)

  it('counts weekdays in IST, with the day changing at IST midnight (18:30 UTC)', () => {
    expect(weekdayIn(at('2026-12-06T12:00:00Z'), IST)).toBe(6) // Sunday
    expect(weekdayIn(at('2026-12-06T18:29:59Z'), IST)).toBe(6) // Sunday 23:59:59 IST
    expect(weekdayIn(at('2026-12-06T18:30:00Z'), IST)).toBe(0) // Monday 00:00 IST
    expect(weekdayIn(at('2026-12-11T18:29:59Z'), IST)).toBe(4) // Friday 23:59:59 IST
    expect(weekdayIn(at('2026-12-11T18:30:00Z'), IST)).toBe(5) // Saturday 00:00 IST
  })

  it('gold is posted Monday to Friday only; BTC and ETH every day', () => {
    const only = ['XAUTUSD' as const]
    expect(canPost('XAUTUSD', at('2026-12-06T12:00:00Z'), only, IST)).toBe(false) // Sunday
    expect(canPost('XAUTUSD', at('2026-12-05T12:00:00Z'), only, IST)).toBe(false) // Saturday
    expect(canPost('XAUTUSD', at('2026-12-07T04:00:00Z'), only, IST)).toBe(true) // Monday
    expect(canPost('XAUTUSD', at('2026-12-11T12:00:00Z'), only, IST)).toBe(true) // Friday
    for (const sym of ['BTCUSD' as const, 'ETHUSD' as const]) {
      expect(canPost(sym, at('2026-12-06T12:00:00Z'), only, IST)).toBe(true) // Sunday
      expect(canPost(sym, at('2026-12-05T12:00:00Z'), only, IST)).toBe(true) // Saturday
    }
  })

  it('the config defaults to gold on weekdays in IST, and checks what it is given', () => {
    const c = parseConfig(undefined)
    expect(c.weekdaysOnly).toEqual(['XAUTUSD'])
    expect(c.scheduleTimezone).toBe('Asia/Kolkata')
    expect(parseConfig({ weekdaysOnly: [] }).weekdaysOnly).toEqual([])
    expect(() => parseConfig({ weekdaysOnly: ['SOLUSD'] })).toThrow(/weekdaysOnly/)
    expect(() => parseConfig({ scheduleTimezone: 'Mars/Base' })).toThrow(/time zone/)
  })
})

describe('closedOnly', () => {
  it('drops the bar that is still forming', () => {
    const c = wave(10, 15)
    const now = c[9].time + 5 * MIN // the last bar closes 10 minutes from now
    expect(closedOnly(c, '15m', now)).toHaveLength(9)
    expect(closedOnly(c, '15m', c[9].time + 15 * MIN)).toHaveLength(10)
  })
})

describe('SUPER INDIBOT alerts', () => {
  const candles = wave(1500, 15)

  it('reports ribbon flips with the indicator\'s entry, ATR stop and four targets', () => {
    const alerts = indibotAlerts('XAUTUSD', '15m', candles, 0)
    expect(alerts.length).toBeGreaterThan(5)
    for (const a of alerts) {
      expect(a.kind).toBe('indibot')
      expect(a.key).toBe(`indibot|XAUTUSD|15m|${a.time}`)
      expect(a.caption.length).toBeLessThanOrEqual(CAPTION_LIMIT)
      expect(a.scene.series.length).toBe(9) // 8 EMAs + EMA 200
      expect(a.scene.lines.map((l) => l.label)).toEqual(['Entry', 'SL', 'TP1', 'TP2', 'TP3', 'TP4'])
      const entry = a.scene.lines[0].price
      const stop = a.scene.lines[1].price
      expect(a.side > 0 ? stop < entry : stop > entry).toBe(true)
      const risk = Math.abs(entry - stop)
      a.scene.lines.slice(2).forEach((l, k) => expect(l.price).toBeCloseTo(entry + a.side * risk * (k + 1), 6))
    }
  })

  it('never repeats: only signals after sinceTime come back', () => {
    const all = indibotAlerts('XAUTUSD', '15m', candles, 0)
    const lastTime = all[all.length - 1].time
    expect(indibotAlerts('XAUTUSD', '15m', candles, lastTime)).toHaveLength(0)
    expect(indibotAlerts('XAUTUSD', '15m', candles, all[all.length - 2].time).map((a) => a.key)).toEqual([all[all.length - 1].key])
  })

  it('each post shows the previous signal\'s profit or loss, held until this one', () => {
    const all = indibotAlerts('XAUTUSD', '15m', candles, 0)
    const sig = indibotSignals(candles, '15m')
    expect(sig).toHaveLength(all.length)
    expect(all[0].simple).not.toContain('Last signal')
    for (let k = 1; k < all.length; k++) {
      const pts = sig[k - 1].points as number
      expect(pts).toBeCloseTo(sig[k - 1].side * (sig[k].entry - sig[k - 1].entry), 9)
      expect(all[k].simple).toContain(`Last signal ${sig[k - 1].side > 0 ? 'BUY' : 'SELL'}`)
      expect(all[k].simple).toContain(fmtDiff('XAUTUSD', pts))
      expect(all[k].simple).toContain(pts > 0 ? '✅ profit' : '❌ loss')
      expect(all[k].caption).toContain(fmtDiff('XAUTUSD', pts))
    }
    // the previous signal is the last one that was POSTED: unposted signals are skipped over
    const skip = sig[3].closedAt
    const some = indibotAlerts('XAUTUSD', '15m', candles, 0, (t) => t !== skip)
    expect(some[4].simple).toContain(fmtPrice('XAUTUSD', sig[2].entry))
  })
})

describe('daily summary', () => {
  const candles = wave(1500, 15)
  const sig = indibotSignals(candles, '15m')

  it('counts trades whose closing signal falls in the window, and marks the last one open', () => {
    const from = sig[3].closedAt
    const to = sig[8].closedAt
    const d = daySummary('XAUTUSD', '15m', candles, from, to)
    // trades closed by signals 4..8
    expect(d.closed.map((t) => t.entry)).toEqual(sig.slice(3, 8).map((t) => t.entry))
    expect(d.open?.entry).toBe(sig[8].entry)
    const t = totals(d.closed)
    expect(t.won + t.lost + t.flat).toBe(5)
    expect(t.points).toBeCloseTo(sig.slice(3, 8).reduce((a, x) => a + (x.points as number), 0), 9)
    expect(t.winPct).toBeCloseTo((t.won / 5) * 100, 9)
    const msg = captionSummary([d], from, to)
    expect(msg).toContain(`✅ ${t.won} profitable`)
    expect(msg).toContain(`❌ ${t.lost} lost`)
    expect(msg).toContain(`Win rate: <b>${Math.round(t.winPct as number)}%</b>`)
    expect(msg).toContain(fmtDiff('XAUTUSD', t.points))
    expect(msg).toContain('Open: ')
  })

  it('says so when nothing closed', () => {
    const d = daySummary('BTCUSD', '15m', candles, candles[0].time, candles[10].time)
    expect(d.closed).toHaveLength(0)
    expect(captionSummary([d], candles[0].time, candles[10].time)).toContain('No signals closed.')
  })

  it('converts New York wall time to UTC through daylight saving', () => {
    expect(zonedToUtc(2026, 12, 11, 17, 55, 'America/New_York')).toBe(Date.UTC(2026, 11, 11, 22, 55)) // EST
    expect(zonedToUtc(2026, 7, 1, 17, 55, 'America/New_York')).toBe(Date.UTC(2026, 6, 1, 21, 55)) // EDT
    expect(zonedToUtc(2026, 12, 0, 17, 55, 'America/New_York')).toBe(Date.UTC(2026, 10, 30, 22, 55)) // day 0 rolls back
  })

  it('is due once a day from 17:55 New York for 30 minutes, covering the 24 hours before', () => {
    const at = { time: '17:55', timeZone: 'America/New_York' }
    const to = Date.UTC(2026, 11, 11, 22, 55)
    expect(summaryDue(to - 60_000, at)).toBeNull()
    expect(summaryDue(to, at)).toEqual({ key: 'summary|2026-12-11', from: to - 24 * 3600_000, to })
    expect(summaryDue(to + 29 * 60_000, at)?.key).toBe('summary|2026-12-11')
    expect(summaryDue(to + 30 * 60_000, at)).toBeNull()
    // the spring-forward day is 23 hours long
    const dst = Date.UTC(2026, 2, 8, 21, 55)
    expect(summaryDue(dst, at)).toEqual({ key: 'summary|2026-03-08', from: dst - 23 * 3600_000, to: dst })
  })
})

describe('Eagle Scalping alerts', () => {
  const candles = wave(1500, 15)

  it('alerts when a pivot is confirmed and labels how many targets price already passed', () => {
    const alerts = eagleAlerts('BTCUSD', '15m', candles, 'Aggressive', 0, false)
    expect(alerts.length).toBeGreaterThan(5)
    for (const a of alerts) {
      expect(a.key.startsWith('eagle|BTCUSD|15m|Aggressive|')).toBe(true)
      expect(a.scene.lines.filter((l) => l.label.startsWith('TP'))).toHaveLength(5)
      expect(a.caption.includes('Fresh') || a.caption.includes('Late')).toBe(true)
      expect(a.scene.vlines[0].label).toMatch(/^swing (low|high)$/)
      // the trade starts on the confirming bar: the marker and every level begin there, not on the pivot
      expect(a.scene.markers[0].t).toBe(a.time)
      expect(a.scene.lines.every((l) => l.from === a.time)).toBe(true)
    }
  })

  it('skipSpent keeps only signals whose first target has not been reached', () => {
    const all = eagleAlerts('BTCUSD', '15m', candles, 'Aggressive', 0, false)
    const fresh = eagleAlerts('BTCUSD', '15m', candles, 'Aggressive', 0, true)
    expect(fresh.length).toBeLessThanOrEqual(all.length)
    for (const a of fresh) expect(a.caption).toContain('Fresh')
  })

  it('sinceTime is the confirmation bar, so a handled pivot is never re-sent', () => {
    const all = eagleAlerts('BTCUSD', '15m', candles, 'Aggressive', 0, false)
    const t = all[all.length - 1].time
    expect(eagleAlerts('BTCUSD', '15m', candles, 'Aggressive', t, false)).toHaveLength(0)
  })
})

describe('footprint bars and alerts', () => {
  it('builds closed bars with buy / sell volume per price row', () => {
    const t0 = Date.UTC(2026, 0, 5)
    const prints: Print[] = [
      [t0 + 1000, 100.2, 2, 1],
      [t0 + 2000, 100.7, 3, -1], // the next 0.5-wide row up
      [t0 + 3000, 99.6, 1, 1],
      [t0 + 5 * MIN + 1000, 101, 4, 1], // next 5m bar, still forming at `now`
    ]
    const bars = buildFpBars(prints, '5m', 0.5, t0 + 5 * MIN + 30_000)
    expect(bars).toHaveLength(1)
    expect(bars[0]).toMatchObject({ open: 100.2, high: 100.7, low: 99.6, close: 99.6 })
    expect(bars[0].rows.get(Math.floor(100.2 / 0.5))).toEqual([2, 0])
    expect(bars[0].rows.get(Math.floor(100.7 / 0.5))).toEqual([0, 3])
  })

  it('the streaming builder (used on the tape files) gives exactly the batch result and stops at the forming bar', () => {
    const t0 = Date.UTC(2026, 0, 5)
    const prints: Print[] = []
    for (let i = 0; i < 4000; i++) prints.push([t0 + i * 1500, 100 + Math.sin(i / 40) * 3, 1 + (i % 3), i % 2 ? 1 : -1])
    const now = t0 + 3000 * 1500
    const batch = buildFpBars(prints, '5m', 0.5, now)
    const live = new FpBuilder('5m', 0.5, now)
    let seen = 0
    for (const [t, p, q, s] of prints) {
      live.add(t, p, q, s)
      seen++
      if (live.done) break
    }
    expect(live.bars).toEqual(batch)
    expect(live.done).toBe(true)
    expect(seen).toBeLessThan(prints.length) // it stopped reading once the forming bar began
  })

  it('needs enough bars before it will signal anything', () => {
    expect(footprintAlerts('BTCUSD', '5m', [], 0)).toEqual([])
  })

  it('any alert it raises is a pending or just-filled trade with the stop on the right side', () => {
    let seed = 5
    const rnd = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    const t0 = Date.UTC(2026, 0, 5)
    const prints: Print[] = []
    let p = 64000
    for (let i = 0; i < 260 * 300; i++) {
      p += (rnd() - 0.5) * 6 + 40 * Math.sin(i / 9000) * 0.01
      prints.push([t0 + i * 1000, Math.round(p / 5) * 5, rnd() * 0.5, rnd() > 0.5 ? 1 : -1])
    }
    const bars = buildFpBars(prints, '5m', 10, t0 + 261 * 5 * MIN)
    expect(bars.length).toBeGreaterThan(150)
    const alerts = footprintAlerts('BTCUSD', '5m', bars, 0, { absorb: true, trap: true, diverge: true })
    for (const a of alerts) {
      const entry = a.scene.lines.find((l) => l.label === 'Entry')!.price
      const stop = a.scene.lines.find((l) => l.label === 'SL')!.price
      expect(a.side > 0 ? stop < entry : stop > entry).toBe(true)
      expect(a.scene.ladder?.rows.length).toBeGreaterThan(0)
      expect(a.scene.deltas).toHaveLength(a.scene.candles.length)
      expect(a.caption.length).toBeLessThanOrEqual(CAPTION_LIMIT)
    }
  })
})

describe('1H/4H block alerts', () => {
  it('any zone it reports is a proper box with both aligned levels and a caption', () => {
    const candles = wave(1600, 60)
    const alerts = blockAlerts('XAUTUSD', '1h', candles, 0)
    for (const a of alerts) {
      const main = a.scene.boxes[0]
      expect(main.top).toBeGreaterThan(main.bottom)
      expect(a.scene.lines.map((l) => l.label.slice(0, 2))).toEqual(['1H', '4H'])
      expect(a.key.startsWith('block|XAUTUSD|1h|')).toBe(true)
      expect(a.caption).toContain('1H/4H')
      expect(a.side).toBe(0)
    }
  })

  it('refuses a chart timeframe coarser than the 1H block timeframe', () => {
    expect(blockAlerts('XAUTUSD', '2h', wave(400, 120), 0)).toEqual([])
  })
})

describe('Telegram client', () => {
  const creds = { token: '123:SECRET-TOKEN', chatId: '-1001' }
  const ok = (): Response => new Response(JSON.stringify({ ok: true, result: { message_id: 42 } }), { status: 200 })

  it('posts the photo, caption and HTML parse mode to the right endpoint', async () => {
    let url = ''
    let form: FormData | null = null
    const res = await sendPhoto(creds, new Uint8Array([1, 2, 3]), '<b>hi</b>', async (u, init) => {
      url = u
      form = init?.body as FormData
      return ok()
    })
    expect(res).toEqual({ ok: true, status: 200, messageId: 42 })
    expect(url).toBe('https://api.telegram.org/bot123:SECRET-TOKEN/sendPhoto')
    expect(form!.get('chat_id')).toBe('-1001')
    expect(form!.get('caption')).toBe('<b>hi</b>')
    expect(form!.get('parse_mode')).toBe('HTML')
    expect(form!.get('photo')).toBeInstanceOf(Blob)
  })

  it('waits for the retry_after Telegram asks for on a 429, then resends', async () => {
    const waits: number[] = []
    let calls = 0
    const res = await sendMessage(
      creds,
      'x',
      async () => (++calls === 1 ? new Response(JSON.stringify({ ok: false, parameters: { retry_after: 7 } }), { status: 429 }) : ok()),
      async (ms) => {
        waits.push(ms)
      },
    )
    expect(res.ok).toBe(true)
    expect(calls).toBe(2)
    expect(waits).toEqual([8000])
  })

  it('never leaks the token in an error', async () => {
    const bad = await sendMessage(creds, 'x', async () => new Response(JSON.stringify({ ok: false, description: 'Unauthorized 123:SECRET-TOKEN' }), { status: 401 }))
    expect(bad.ok).toBe(false)
    expect(bad.description).not.toContain('SECRET-TOKEN')
    const down = await sendPhoto(creds, new Uint8Array(), 'c', async () => {
      throw new Error('connect failed https://api.telegram.org/bot123:SECRET-TOKEN/sendPhoto')
    })
    expect(down.ok).toBe(false)
    expect(down.description).not.toContain('SECRET-TOKEN')
    expect(redact('a 123:SECRET-TOKEN b', creds.token)).toBe('a <token> b')
  })
})

describe('state', () => {
  it('tracks what was sent and the bar each watcher has handled', () => {
    const s = emptyState()
    expect(hasSent(s, 'k')).toBe(false)
    markSent(s, 'k', 1000)
    expect(hasSent(s, 'k')).toBe(true)
    expect(getSince(s, 'w')).toBeUndefined()
    setSince(s, 'w', 500)
    setSince(s, 'w', 300) // never moves backwards
    expect(getSince(s, 'w')).toBe(500)
  })

  it('survives a save / load round trip and a corrupt file', () => {
    const s = emptyState()
    markSent(s, 'a', 1)
    setSince(s, 'w', 9)
    expect(parseState(JSON.stringify(s))).toEqual(s)
    expect(parseState('{not json')).toEqual(emptyState())
    expect(parseState('{"v":2}')).toEqual(emptyState())
    expect(parseState(null)).toEqual(emptyState())
  })

  it('prunes old sent records but keeps recent ones', () => {
    const s = emptyState()
    const now = 100 * 24 * 3600 * 1000
    markSent(s, 'old', now - 20 * 24 * 3600 * 1000)
    markSent(s, 'new', now - 1000)
    prune(s, now)
    expect(Object.keys(s.sent)).toEqual(['new'])
  })
})

describe('config', () => {
  it('defaults cover gold, BTC and ETH only', () => {
    expect(parseConfig(undefined).symbols).toEqual(['XAUTUSD', 'BTCUSD', 'ETHUSD'])
    expect(countWatchers(DEFAULT_CONFIG)).toBe(3)
  })

  it('posts SUPER INDIBOT only by default, with the daily summary before gold\'s session', () => {
    const c = parseConfig(undefined)
    expect(c.indibot).toEqual([{ tf: '5m' }])
    expect(c.eagle).toEqual([])
    expect(c.footprint).toEqual([])
    expect(c.blocks).toBeNull()
    expect(c.summary).toEqual({ time: '17:55', timeZone: 'America/New_York' })
    expect(parseConfig({ eagle: [{ tf: '5m', mode: 'Aggressive', skipSpent: false }] }).eagle[0].skipSpent).toBe(false)
  })

  it('checks the summary setting', () => {
    expect(parseConfig({ summary: null }).summary).toBeNull()
    expect(parseConfig({ summary: { time: '09:00' } }).summary).toEqual({ time: '09:00', timeZone: 'America/New_York' })
    expect(() => parseConfig({ summary: { time: '25:00' } })).toThrow(/HH:MM/)
    expect(() => parseConfig({ summary: { time: '17:55', timeZone: 'Mars/Base' } })).toThrow(/time zone/)
  })

  it('rejects any other market, so the bot can never post one', () => {
    expect(() => parseConfig({ symbols: ['XAUTUSD', 'SOLUSD'] })).toThrow(/only covers/)
  })

  it('rejects typos loudly', () => {
    expect(() => parseConfig({ eagle: [{ tf: '7m', mode: 'Day' }] })).toThrow(/timeframe/)
    expect(() => parseConfig({ eagle: [{ tf: '15m', mode: 'Fast' }] })).toThrow(/mode/)
    expect(() => parseConfig({ footprint: [{ tf: '5m', setups: { nonsense: true } }] })).toThrow(/unknown setup/)
    expect(() => parseConfig({ blocks: { tf: '4h' } })).toThrow(/1h or lower/)
    expect(() => parseConfig({ pollSec: 1 })).toThrow(/pollSec/)
  })

  it('accepts a partial config on top of the defaults', () => {
    const c = parseConfig({ symbols: ['XAUTUSD'], eagle: [{ tf: '5m', mode: 'Aggressive' }], blocks: null, eagleSkipSpent: true })
    expect(c.symbols).toEqual(['XAUTUSD'])
    expect(c.eagle).toEqual([{ tf: '5m', mode: 'Aggressive' }])
    expect(c.blocks).toBeNull()
    expect(c.eagleSkipSpent).toBe(true)
    expect(c.indibot).toEqual(DEFAULT_CONFIG.indibot)
  })
})
