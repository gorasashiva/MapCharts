/**
 * Market sessions + previous 1H / 4H high & low.
 *
 * Sessions are defined in their own city's local time, so daylight saving is
 * detected automatically from the platform's timezone database (Intl):
 *   Asia     — Tokyo time (Japan has no DST)
 *   London   — UK time (BST from the last Sunday of March to the last Sunday of October)
 *   New York — US Eastern time (EDT from the 2nd Sunday of March to the 1st Sunday of November)
 * Each session instance tracks its high / low over the bars inside it (growing
 * live while the session is open).
 *
 * Previous 1H / 4H high & low: the high / low of the last COMPLETED 1-hour and
 * 4-hour candle (UTC-aligned, as exchanges build them), as a step series — at
 * every bar the level is the previous period's extreme — so it never looks
 * ahead and follows bar replay.
 *
 * Pure — no DOM / engine.
 */

export interface SessBar {
  time: number
  high: number
  low: number
}

export type SessTz = 'Asia/Tokyo' | 'Europe/London' | 'America/New_York' | 'Asia/Kolkata' | 'UTC'

export interface SessionDef {
  name: string
  tz: SessTz
  /** Local minutes of day; end <= start means the session runs past local midnight. */
  start: number
  end: number
  enabled: boolean
}

export interface SessionsOptions {
  sessions: SessionDef[]
  weekdaysOnly: boolean
}

export const SESSIONS_DEFAULTS: SessionsOptions = {
  sessions: [
    { name: 'Asia', tz: 'Asia/Tokyo', start: 9 * 60, end: 18 * 60, enabled: true },
    { name: 'London', tz: 'Europe/London', start: 8 * 60, end: 17 * 60, enabled: true },
    { name: 'New York', tz: 'America/New_York', start: 8 * 60, end: 17 * 60, enabled: true },
  ],
  weekdaysOnly: true,
}

export interface SessionBox {
  /** Index into options.sessions. */
  session: number
  name: string
  /** First / last bar inside the session. */
  start: number
  end: number
  /** Scheduled session end (epoch ms) — the box can be drawn to here while the session is live. */
  scheduledEnd: number
  high: number
  low: number
  /** The last bar loaded is inside this session and it has not ended yet. */
  live: boolean
}

export interface PrevLevelSegment {
  /** First bar of the period this level applies to (the current 1H / 4H period). */
  from: number
  /** Last bar of that period loaded. */
  to: number
  high: number
  low: number
}

export interface SessionsResult {
  boxes: SessionBox[]
  /** Previous completed 1H / 4H candle high & low, one segment per period (empty when the chart timeframe is too coarse). */
  prev1h: PrevLevelSegment[]
  prev4h: PrevLevelSegment[]
}

const MIN = 60_000
const HOUR = 3_600_000
const DAY = 86_400_000

const offsetFmt = new Map<SessTz, Intl.DateTimeFormat>()
const offsetCache = new Map<string, number>()

/**
 * UTC offset (minutes) of a zone at instant t, read from the platform's timezone database (Intl), so daylight
 * saving is detected for any year and follows rule changes. Offsets only change on a whole UTC hour, so one
 * lookup per zone per hour is exact (formatToParts is slow and this runs for every bar).
 */
export function tzOffsetMin(tz: SessTz, t: number): number {
  if (tz === 'UTC') return 0
  const hour = Math.floor(t / HOUR)
  const key = `${tz}|${hour}`
  const hit = offsetCache.get(key)
  if (hit !== undefined) return hit
  let f = offsetFmt.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
    offsetFmt.set(tz, f)
  }
  const at = hour * HOUR
  const part = (k: string): number => Number(f.formatToParts(at).find((x) => x.type === k)?.value)
  const off = Math.round((Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute')) - at) / MIN)
  if (offsetCache.size > 20_000) offsetCache.clear()
  offsetCache.set(key, off)
  return off
}

/**
 * Typical bar spacing (ms): the median gap between the last bars. A single odd gap (weekend, a data hole, the
 * first two loaded bars) must not decide how wide a bar is.
 */
export function barSpacing(bars: { time: number }[]): number {
  const gaps: number[] = []
  for (let i = Math.max(1, bars.length - 60); i < bars.length; i++) {
    const g = bars[i].time - bars[i - 1].time
    if (g > 0) gaps.push(g)
  }
  if (!gaps.length) return MIN
  gaps.sort((x, y) => x - y)
  return gaps[Math.floor(gaps.length / 2)]
}

/** Local wall-clock of t in tz, as fake-UTC ms (read with getUTC*). */
export function localClock(tz: SessTz, t: number): number {
  return t + tzOffsetMin(tz, t) * MIN
}

/** If t is inside the session, the local midnight (fake-UTC ms) of the day the session started on; else null. */
function sessionDay(def: SessionDef, t: number): number | null {
  const lc = localClock(def.tz, t)
  const m = Math.floor((lc % DAY) / MIN)
  const midnight = lc - (lc % DAY)
  if (def.start < def.end) return m >= def.start && m < def.end ? midnight : null
  if (m >= def.start) return midnight
  if (m < def.end) return midnight - DAY
  return null
}

/** Epoch ms of the scheduled end of a session that started on local day `dayMidnight`. */
function scheduledEnd(def: SessionDef, dayMidnight: number): number {
  const endLocal = dayMidnight + (def.end <= def.start ? DAY : 0) + def.end * MIN
  const guess = endLocal - tzOffsetMin(def.tz, endLocal) * MIN
  return endLocal - tzOffsetMin(def.tz, guess) * MIN
}

function prevLevels(bars: SessBar[], periodMs: number): PrevLevelSegment[] {
  const out: PrevLevelSegment[] = []
  let curKey = Number.NaN
  let curHi = -Infinity
  let curLo = Infinity
  let prev: { key: number; hi: number; lo: number } | null = null
  let seg: PrevLevelSegment | null = null
  for (const b of bars) {
    const key = b.time - (b.time % periodMs)
    if (key !== curKey) {
      if (Number.isFinite(curKey)) prev = { key: curKey, hi: curHi, lo: curLo }
      curKey = key
      curHi = -Infinity
      curLo = Infinity
      // only the immediately preceding period counts (a data gap leaves no "previous" level)
      seg = prev && prev.key === key - periodMs ? { from: b.time, to: b.time, high: prev.hi, low: prev.lo } : null
      if (seg) out.push(seg)
    }
    curHi = Math.max(curHi, b.high)
    curLo = Math.min(curLo, b.low)
    if (seg) seg.to = b.time
  }
  return out
}

export function computeSessions(bars: SessBar[], opts: Partial<SessionsOptions> = {}): SessionsResult {
  const o: SessionsOptions = { ...SESSIONS_DEFAULTS, ...opts }
  const boxes: SessionBox[] = []
  const n = bars.length
  if (!n) return { boxes, prev1h: [], prev4h: [] }
  const barMs = barSpacing(bars)

  o.sessions.forEach((def, si) => {
    if (!def.enabled) return
    let cur: (SessionBox & { day: number }) | null = null
    for (let i = 0; i < n; i++) {
      const b = bars[i]
      const day = sessionDay(def, b.time)
      const wd = day === null ? -1 : new Date(day).getUTCDay()
      if (day === null || (o.weekdaysOnly && (wd === 0 || wd === 6))) {
        cur = null
        continue
      }
      if (!cur || cur.day !== day) {
        cur = { session: si, name: def.name, start: b.time, end: b.time, scheduledEnd: scheduledEnd(def, day), high: b.high, low: b.low, live: false, day }
        boxes.push(cur)
      } else {
        cur.end = b.time
        if (b.high > cur.high) cur.high = b.high
        if (b.low < cur.low) cur.low = b.low
      }
    }
  })
  const last = bars[n - 1].time
  for (const bx of boxes) bx.live = bx.end === last && last + barMs < bx.scheduledEnd
  boxes.sort((a, b) => a.start - b.start)

  return {
    boxes: boxes.map(({ session, name, start, end, scheduledEnd: se, high, low, live }) => ({ session, name, start, end, scheduledEnd: se, high, low, live })),
    prev1h: barMs <= HOUR ? prevLevels(bars, HOUR) : [],
    prev4h: barMs <= 4 * HOUR ? prevLevels(bars, 4 * HOUR) : [],
  }
}
