import { useEffect, useState } from 'react'
import { api, apiPost, num } from './lib.js'

const rupee = (v) => (Number.isFinite(v) ? '$' + num(v, 0) : '—')

function Field({ label, value, onChange, step = 'any', suffix }) {
  return (
    <div className="field">
      <label>{label}{suffix ? ` (${suffix})` : ''}</label>
      <input type="number" step={step} value={value} onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))} />
    </div>
  )
}

/* ---------------- Calculator ---------------- */
export function Calculator({ board, symbols }) {
  const [sym, setSym] = useState(board?.symbol || symbols[0]?.symbol || 'BTC')
  const lotOf = (s) => symbols.find((x) => x.symbol === s)?.lot || 1
  const [lot, setLot] = useState(lotOf(sym))
  useEffect(() => setLot(lotOf(sym)), [sym, symbols]) // eslint-disable-line react-hooks/exhaustive-deps

  // position sizing
  const [capital, setCapital] = useState(10000)
  const [riskPct, setRiskPct] = useState(2)
  const [entry, setEntry] = useState(120)
  const [stop, setStop] = useState(95)
  const riskPerLot = Math.max(0, (entry - stop) * lot)
  const riskBudget = (capital * riskPct) / 100
  const lotsByRisk = riskPerLot > 0 ? Math.floor(riskBudget / riskPerLot) : 0
  const lotsByCap = entry > 0 ? Math.floor(capital / (entry * lot)) : 0
  const lots = Math.min(lotsByRisk, lotsByCap)

  // income planner
  const [target, setTarget] = useState(200)
  const [ptsPerTrade, setPtsPerTrade] = useState(10)
  const [trades, setTrades] = useState(2)
  const [winRate, setWinRate] = useState(60)
  const [lossPts, setLossPts] = useState(8)
  const [prem, setPrem] = useState(120)
  const expPerLot = trades * lot * ((winRate / 100) * ptsPerTrade - (1 - winRate / 100) * lossPts)
  const lotsNeeded = expPerLot > 0 ? Math.ceil(target / expPerLot) : null
  const capitalNeeded = lotsNeeded ? lotsNeeded * lot * prem : null

  return (
    <div className="page">
      <h1 className="dash-title">Calculator</h1>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 20 }}>
        <select value={sym} onChange={(e) => setSym(e.target.value)}>
          {symbols.map((s) => <option key={s.symbol}>{s.symbol}</option>)}
        </select>
        <span className="muted">contract size (units)</span>
        <input type="number" value={lot} style={{ width: 100 }} onChange={(e) => setLot(Number(e.target.value) || 1)} />
      </div>
      <div className="grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <div className="card">
          <div className="caps" style={{ marginBottom: 16 }}>Position sizing (options buying)</div>
          <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <Field label="Capital" suffix="$" value={capital} onChange={setCapital} />
            <Field label="Risk per trade" suffix="%" value={riskPct} onChange={setRiskPct} />
            <Field label="Entry premium" suffix="$" value={entry} onChange={setEntry} />
            <Field label="Stop-loss premium" suffix="$" value={stop} onChange={setStop} />
          </div>
          <div className="muted" style={{ marginTop: 8 }}>Lots to trade</div>
          <div className="result">{lots} <span className="muted" style={{ fontSize: 18 }}>lots · {num(lots * lot)} qty</span></div>
          <div className="kv"><span className="muted">Risk budget</span><span>{rupee(riskBudget)}</span></div>
          <div className="kv"><span className="muted">Risk per lot</span><span>{rupee(riskPerLot)}</span></div>
          <div className="kv"><span className="muted">Capital deployed</span><span>{rupee(lots * lot * entry)}</span></div>
          <div className="kv"><span className="muted">Max loss at stop</span><span className="red">{rupee(lots * riskPerLot)}</span></div>
          {lotsByCap < lotsByRisk && <div className="muted" style={{ marginTop: 10, fontSize: 13 }}>Capped by available capital, not risk.</div>}
        </div>
        <div className="card">
          <div className="caps" style={{ marginBottom: 16 }}>Income planner</div>
          <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <Field label="Daily income target" suffix="$" value={target} onChange={setTarget} />
            <Field label="Avg premium paid" suffix="$" value={prem} onChange={setPrem} />
            <Field label="Points captured on wins" value={ptsPerTrade} onChange={setPtsPerTrade} />
            <Field label="Points lost on losses" value={lossPts} onChange={setLossPts} />
            <Field label="Trades per day" value={trades} onChange={setTrades} step="1" />
            <Field label="Win rate" suffix="%" value={winRate} onChange={setWinRate} />
          </div>
          <div className="muted" style={{ marginTop: 8 }}>Lots needed per trade</div>
          <div className="result">{lotsNeeded ?? '—'} <span className="muted" style={{ fontSize: 18 }}>{lotsNeeded ? `lots · capital ${rupee(capitalNeeded)}` : 'negative expectancy'}</span></div>
          <div className="kv"><span className="muted">Expected per lot per day</span><span className={expPerLot >= 0 ? 'green' : 'red'}>{rupee(expPerLot)}</span></div>
          <div className="kv"><span className="muted">Expected monthly (20 days)</span><span>{lotsNeeded ? rupee(lotsNeeded * expPerLot * 20) : '—'}</span></div>
          <div className="kv"><span className="muted">Return on capital / month</span><span>{lotsNeeded ? `${num((lotsNeeded * expPerLot * 20 / capitalNeeded) * 100, 1)}%` : '—'}</span></div>
        </div>
      </div>
      <div className="footnote" style={{ fontSize: 13 }}>Planning tool only. It ignores brokerage, STT, slippage and gap risk. Not investment advice.</div>
    </div>
  )
}

/* ---------------- Integrations (data source) ---------------- */
export function Integrations({ symbols, onSaved }) {
  const [s, setS] = useState(null)
  const [check, setCheck] = useState(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    api('settings').then(setS).catch((e) => setCheck({ ok: false, message: e.message }))
  }, [])
  if (!s) return <div className="page muted">{check ? check.message : 'Loading…'}</div>

  const save = async (patch) => {
    setBusy(true)
    setCheck(null)
    try {
      const r = await apiPost('settings', patch)
      setS(r.settings)
      setCheck(r.check || { ok: true, message: 'Saved.' })
      onSaved?.()
    } catch (e) {
      setCheck({ ok: false, message: e.message })
    } finally {
      setBusy(false)
    }
  }
  const all = s.poll_symbols.length === 0
  const togglePoll = (sym) => {
    const base = all ? symbols.map((x) => x.symbol) : s.poll_symbols
    const list = base.includes(sym) ? base.filter((x) => x !== sym) : [...base, sym]
    setS({ ...s, poll_symbols: list.length === symbols.length ? [] : list })
  }

  return (
    <div className="page" style={{ maxWidth: 1100 }}>
      <h1 className="dash-title">Integrations</h1>
      <div className="card" style={{ marginBottom: 20 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div style={{ fontSize: 22, fontWeight: 600 }}>Delta Exchange India</div>
            <div className="muted">Option chains, open interest, implied volatility, greeks and candles for every coin that lists options</div>
          </div>
          <span className="status"><span className="dot" style={{ background: 'var(--green)' }} />Live · no key needed</span>
        </div>
        <div className="muted" style={{ marginTop: 16, fontSize: 13, lineHeight: 1.6 }}>
          The data is Delta's public market-data API, so there is no token to paste and nothing to renew. Coins available now:{' '}
          <b>{symbols.map((x) => x.symbol).join(', ') || '—'}</b>. New listings appear here and in the coin pills automatically.
        </div>
        <div style={{ marginTop: 14 }}>
          <button className="btn" disabled={busy} onClick={() => save({})}>{busy ? 'Checking…' : 'Test connection'}</button>
          {check && <div className={`notice ${check.ok ? 'ok' : 'err'}`} style={{ marginTop: 14 }}>{check.message}</div>}
        </div>
      </div>

      <div className="card">
        <div style={{ fontSize: 20, fontWeight: 600, marginBottom: 14 }}>Engine settings</div>
        <div className="field">
          <label>Coins recorded for Replay and history (all of them by default; any coin can still be opened on demand)</label>
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
            {symbols.map((x) => (
              <label key={x.symbol} className="toggle"><input type="checkbox" checked={all || s.poll_symbols.includes(x.symbol)} onChange={() => togglePoll(x.symbol)} />{x.symbol}</label>
            ))}
          </div>
        </div>
        <div className="field" style={{ maxWidth: 260 }}>
          <label>Upcoming expiries recorded per coin</label>
          <input type="number" min="1" max="8" value={s.poll_expiries} onChange={(e) => setS({ ...s, poll_expiries: Number(e.target.value) })} />
        </div>
        <div className="field" style={{ maxWidth: 240 }}>
          <label>Risk-free rate (for gamma re-pricing)</label>
          <input type="number" step="0.005" value={s.risk_free_rate} onChange={(e) => setS({ ...s, risk_free_rate: Number(e.target.value) })} />
        </div>
        <button className="btn primary" disabled={busy} onClick={() => save({
          poll_symbols: s.poll_symbols, poll_expiries: s.poll_expiries, risk_free_rate: s.risk_free_rate,
        })}>Save settings</button>
      </div>
    </div>
  )
}
