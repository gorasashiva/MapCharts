// API client + formatting helpers (USD amounts, IST times)

// Relative to the page, so the app works at / (standalone) and at /gexindia/ (embedded in the charting platform).
const API = `${import.meta.env.BASE_URL}api/`

export async function api(path, params) {
  const qs = params ? '?' + new URLSearchParams(Object.entries(params).filter(([, v]) => v != null && v !== '')) : ''
  const r = await fetch(`${API}${path}${qs}`)
  if (!r.ok) {
    let msg = `${r.status}`
    try { msg = (await r.json()).detail || msg } catch { /* ignore */ }
    throw new Error(msg)
  }
  return r.json()
}

export async function apiPost(path, body) {
  const r = await fetch(`${API}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  if (!r.ok) throw new Error((await r.text()) || r.status)
  return r.json()
}

const MINUS = '−'

/** Compact dollar amount: $1.23B / $12.5M / $45K */
export function usd(v, { sign = false, sym = true } = {}) {
  if (v == null || Number.isNaN(v)) return '—'
  const a = Math.abs(v)
  let s
  if (a >= 1e9) s = (a / 1e9).toFixed(a >= 1e10 ? 1 : 2) + 'B'
  else if (a >= 1e6) s = (a / 1e6).toFixed(a >= 1e8 ? 0 : a >= 1e7 ? 1 : 2) + 'M'
  else if (a >= 1e3) s = (a / 1e3).toFixed(a >= 1e5 ? 0 : 1) + 'K'
  else s = a.toFixed(0)
  const pre = v < 0 ? MINUS : sign ? '+' : ''
  return pre + (sym ? '$' : '') + s
}

export function num(v, d = 0) {
  if (v == null || Number.isNaN(v)) return '—'
  return Number(v).toLocaleString('en-IN', { maximumFractionDigits: d, minimumFractionDigits: d })
}

export function signed(v, d = 0) {
  if (v == null || Number.isNaN(v)) return '—'
  return (v < 0 ? MINUS : '+') + num(Math.abs(v), d)
}

export const IST = 'Asia/Kolkata'

export function hhmm(ts) {
  return new Date(ts * 1000).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: IST })
}
export function hhmmss(ts) {
  return new Date(ts * 1000).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: IST })
}

export function todayIST() {
  return new Date().toLocaleDateString('en-CA', { timeZone: IST })
}

let asOfDay = null
/** While replaying, DTE is counted from the replayed day instead of today. */
export function setAsOfDay(day) { asOfDay = day }

export function dte(expiry) {
  if (!expiry) return 0
  const a = new Date((asOfDay || todayIST()) + 'T00:00:00Z')
  const b = new Date(expiry + 'T00:00:00Z')
  return Math.max(0, Math.round((b - a) / 86400000))
}

export function expLong(expiry) {
  if (!expiry) return ''
  return new Date(expiry + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
}
export function expShort(expiry) {
  return expiry ? expiry.slice(5) : ''
}
export function dayLong(day) {
  if (!day) return ''
  return new Date(day + 'T00:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }).toUpperCase()
}

/** Pick the strikes around spot, sorted high → low. */
export function visibleStrikes(board, each = 15) {
  const s = [...board.strikes].sort((a, b) => a.strike - b.strike)
  let i = s.findIndex((x) => x.strike >= board.spot)
  if (i < 0) i = s.length
  return s.slice(Math.max(0, i - each), i + each).reverse()
}

/** Session point at/before `ts`. */
export function sessionAt(session, ts) {
  let best = null
  for (const p of session) {
    if (p.ts <= ts) best = p
    else break
  }
  return best
}

export function levelsText(board) {
  const lv = board.levels
  return [
    `${board.symbol} ${board.expiry} · spot ${num(board.spot, 2)}`,
    lv.call_resistance && `Call Resistance ${num(lv.call_resistance.strike)} (${usd(lv.call_resistance.gex)})`,
    lv.put_support && `Put Support ${num(lv.put_support.strike)} (${usd(lv.put_support.gex)})`,
    lv.hvl && `HVL ${num(lv.hvl, 2)}`,
    `Net GEX ${usd(board.totals.net_gex)} · ${board.totals.regime} gamma`,
  ].filter(Boolean).join('\n')
}
