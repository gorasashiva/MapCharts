// GLD option chain from Nasdaq's public quote API, in the MAP V3 recorder's row format.
//
// Why: the recorder's original source, CBOE's free delayed-quotes feed, has been behind Cloudflare bot protection
// since 20 Nov 2026 (every automated request gets "Sorry, you have been blocked"). Nasdaq's quote pages serve the
// same OCC open interest and consolidated volume per strike to a plain request, but no implied volatility (its
// greeks page reports IV 0), so the IV is solved here from each strike's out-of-the-money option price.
//
//   chain  https://api.nasdaq.com/api/quote/{u}/option-chain?assetclass=etf&limit=10000&fromdate=all&...
//   quote  https://api.nasdaq.com/api/quote/{u}/info?assetclass=etf
//
// IV: Black-Scholes with r = 0 (the rate MAP V3's gamma uses), priced at the last regular-session close when the
// market is shut (the option prices are that session's) or at the live price while it is open. Mid when a two-sided
// quote exists, else the last trade. One IV per strike (calls and puts share it, as put-call parity implies), from
// the out-of-the-money side; prices at the minimum tick or outside 2–300% IV are dropped, a 3-strike median
// removes stale-print spikes, and gaps are filled by linear interpolation across strikes (flat past the ends).
// Pure — no network.

import { nyTime, optionExpiryMs } from './nyClock.ts'

/** [expiry ms, 1 = call / 0 = put, strike, open interest, IV (decimal), volume] — MapV3Row. */
export type ChainRow = [number, 0 | 1, number, number, number, number]

export interface NasdaqUnderlying {
  /** Latest price (live, or the last close when the market is shut). */
  price: number
  /** Close of the regular session before `nyDate`. */
  prevClose: number
  /** Price and time the option prices belong to (the last regular close, or now while open). */
  pricingSpot: number
  pricingTime: number
}

const YEAR_MS = 365 * 86_400_000
const MONTHS: Record<string, string> = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' }
const LONG_MONTHS: Record<string, string> = { January: '01', February: '02', March: '03', April: '04', May: '05', June: '06', July: '07', August: '08', September: '09', October: '10', November: '11', December: '12' }

/** "$1,340.83" / "+2.69" / "1,830" / "--" → number (NaN when absent). */
export function num(v: unknown): number {
  if (typeof v === 'number') return v
  if (typeof v !== 'string') return Number.NaN
  const s = v.replace(/[$,%\s]/g, '')
  if (!s || s === '--' || s === 'N/A') return Number.NaN
  return Number(s)
}

/** "December 18, 2026" → "2026-12-18". */
function longDate(s: string): string | null {
  const m = /^([A-Z][a-z]+) (\d{1,2}), (\d{4})$/.exec(s.trim())
  if (!m || !LONG_MONTHS[m[1]]) return null
  return `${m[3]}-${LONG_MONTHS[m[1]]}-${m[2].padStart(2, '0')}`
}

/** "Closed at Dec 10, 2026 4:00 PM ET" → "2026-12-10". */
function closedDate(s: string): string | null {
  const m = /Closed at ([A-Z][a-z]{2}) (\d{1,2}), (\d{4})/.exec(s)
  if (!m || !MONTHS[m[1]]) return null
  return `${m[3]}-${MONTHS[m[1]]}-${m[2].padStart(2, '0')}`
}

export interface QuoteSide {
  lastSalePrice?: string | null
  netChange?: string | null
  lastTradeTimestamp?: string | null
}

/** Underlying prices from the info endpoint's `data`, for a snapshot belonging to NY date `nyDate`. */
export function nasdaqUnderlying(data: { primaryData?: QuoteSide | null; secondaryData?: QuoteSide | null }, nyDate: string, now: number): NasdaqUnderlying | null {
  const p = data.primaryData ?? {}
  const s = data.secondaryData ?? {}
  const price = num(p.lastSalePrice)
  const sDay = closedDate(String(s.lastTradeTimestamp ?? ''))
  const pDay = closedDate(String(p.lastTradeTimestamp ?? ''))
  const closeDay = sDay ?? pDay
  const closeSide = sDay ? s : p
  const close = closeDay ? num(closeSide.lastSalePrice) : Number.NaN
  if (closeDay && close > 0) {
    // the latest regular close is the previous session's, unless it is the snapshot's own day (the 16:20 snapshot)
    const prevClose = closeDay === nyDate ? close - num(closeSide.netChange) : close
    if (!(prevClose > 0)) return null
    return { price: price > 0 ? price : close, prevClose, pricingSpot: close, pricingTime: nyTime(closeDay, 16, 0) }
  }
  // regular session in progress: the net change is against the previous close
  const chg = num(p.netChange)
  if (price > 0 && Number.isFinite(chg)) return { price, prevClose: price - chg, pricingSpot: price, pricingTime: now }
  return null
}

const normCdf = (x: number): number => {
  // Abramowitz-Stegun 7.1.26 (error < 1.5e-7)
  const z = Math.abs(x) / Math.SQRT2
  const t = 1 / (1 + 0.3275911 * z)
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z)
  return x >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf)
}

export function bsPrice(call: boolean, spot: number, strike: number, iv: number, years: number): number {
  const v = iv * Math.sqrt(years)
  const d1 = (Math.log(spot / strike) + 0.5 * v * v) / v
  const d2 = d1 - v
  return call ? spot * normCdf(d1) - strike * normCdf(d2) : strike * normCdf(-d2) - spot * normCdf(-d1)
}

/** IV that prices the option at `price` (bisection), or NaN when no IV in 2–300% does. */
export function impliedVol(call: boolean, price: number, spot: number, strike: number, years: number): number {
  if (!(price > 0 && spot > 0 && strike > 0 && years > 0)) return Number.NaN
  let lo = 0.02
  let hi = 3
  if (bsPrice(call, spot, strike, lo, years) > price || bsPrice(call, spot, strike, hi, years) < price) return Number.NaN
  for (let k = 0; k < 60; k++) {
    const mid = (lo + hi) / 2
    if (bsPrice(call, spot, strike, mid, years) > price) hi = mid
    else lo = mid
  }
  return (lo + hi) / 2
}

export interface RawRow {
  expirygroup?: string | null
  strike?: string | null
  c_Last?: string | null
  c_Bid?: string | null
  c_Ask?: string | null
  c_Volume?: string | null
  c_Openinterest?: string | null
  p_Last?: string | null
  p_Bid?: string | null
  p_Ask?: string | null
  p_Volume?: string | null
  p_Openinterest?: string | null
}

const MIN_TICK = 0.01

/** Option price to solve IV from: mid of a two-sided quote, else the last trade. */
function priceOf(last: unknown, bid: unknown, ask: unknown): number {
  const b = num(bid)
  const a = num(ask)
  if (b > 0 && a >= b) return (a + b) / 2
  return num(last)
}

/** All contracts in the chain's `data.table.rows`, with IVs solved at `u.pricingSpot` / `u.pricingTime`. */
export function parseNasdaqChain(rows: RawRow[], u: NasdaqUnderlying): ChainRow[] {
  const byExpiry = new Map<number, { strike: number; c: RawRow }[]>()
  let expiry = Number.NaN
  for (const r of rows) {
    if (r.expirygroup) {
      const d = longDate(r.expirygroup)
      expiry = d ? optionExpiryMs(d) : Number.NaN
      continue
    }
    const strike = num(r.strike)
    if (!Number.isFinite(expiry) || !(strike > 0)) continue
    const list = byExpiry.get(expiry) ?? []
    list.push({ strike, c: r })
    byExpiry.set(expiry, list)
  }
  const out: ChainRow[] = []
  const S = u.pricingSpot
  for (const [exp, list] of byExpiry) {
    list.sort((a, b) => a.strike - b.strike)
    const years = (exp - u.pricingTime) / YEAR_MS
    // one IV per strike from the out-of-the-money side
    const raw = list.map(({ strike, c }) => {
      const call = strike >= S
      const price = call ? priceOf(c.c_Last, c.c_Bid, c.c_Ask) : priceOf(c.p_Last, c.p_Bid, c.p_Ask)
      return price > MIN_TICK + 1e-9 ? impliedVol(call, price, S, strike, years) : Number.NaN
    })
    // 3-strike median against stale prints, then fill gaps across strikes
    const med = raw.map((v, i) => {
      if (!Number.isFinite(v)) return v
      const w = [raw[i - 1], v, raw[i + 1]].filter((x): x is number => Number.isFinite(x)).sort((a, b) => a - b)
      return w.length === 3 ? w[1] : v
    })
    const known: [number, number][] = []
    med.forEach((v, i) => {
      if (Number.isFinite(v)) known.push([i, v])
    })
    const iv = med.map((v, i) => {
      if (Number.isFinite(v)) return v
      if (!known.length) return 0
      let left: [number, number] | undefined
      let right: [number, number] | undefined
      for (const k of known) {
        if (k[0] < i) left = k
        else if (k[0] > i && !right) right = k
      }
      if (left && right) {
        const x0 = list[left[0]].strike
        const x1 = list[right[0]].strike
        return left[1] + ((right[1] - left[1]) * (list[i].strike - x0)) / (x1 - x0)
      }
      return (left ?? right)![1]
    })
    list.forEach(({ strike, c }, i) => {
      out.push([exp, 1, strike, num(c.c_Openinterest) || 0, iv[i], num(c.c_Volume) || 0])
      out.push([exp, 0, strike, num(c.p_Openinterest) || 0, iv[i], num(c.p_Volume) || 0])
    })
  }
  return out
}
