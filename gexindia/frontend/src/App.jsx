import { useCallback, useEffect, useRef, useState } from 'react'
import { api, dayLong, hhmm, setAsOfDay, todayIST } from './lib.js'
import { ReplayBar, daysFor } from './Replay.jsx'
import { Icon } from './ui.jsx'
import Dashboard from './Dashboard.jsx'
import GexPage from './Gex.jsx'
import ChartPage from './ChartPage.jsx'
import { Calculator, Integrations } from './Tools.jsx'
import { ScalePage } from './Scale.jsx'

const NAV = [
  ['MARKET', [['dashboard', 'Dashboard', Icon.dashboard], ['gex', 'GEX', Icon.gex], ['chart', 'Chart', Icon.chart]]],
  ['TOOLS', [['scale', 'Scale', Icon.scale], ['calculator', 'Calculator', Icon.calc], ['integrations', 'Integrations', Icon.plug]]],
]
const NEEDS_BOARD = new Set(['dashboard', 'gex', 'chart', 'scale'])

export default function App() {
  const [page, setPage] = useState(() => localStorage.getItem('page') || 'dashboard')
  const [symbol, setSymbol] = useState(() => localStorage.getItem('symbol') || 'BTC')
  const [symbols, setSymbols] = useState([])
  const [expiries, setExpiries] = useState([])
  const [expiry, setExpiry] = useState(null)
  const [board, setBoard] = useState(null)
  const [error, setError] = useState(null)
  const [status, setStatus] = useState(null)
  const [version, setVersion] = useState(0)
  // replay: { day, expiry, ts, playing, speed } while revisiting a recorded session, else null
  const [replay, setReplay] = useState(null)
  const [rIndex, setRIndex] = useState([])
  const [times, setTimes] = useState([])
  const replaying = replay != null

  const go = (p) => { localStorage.setItem('page', p); setPage(p) }
  const pickSymbol = (s) => { localStorage.setItem('symbol', s); setSymbol(s) }

  useEffect(() => {
    api('symbols').then((list) => {
      setSymbols(list)
      // a saved coin that Delta no longer lists options on falls back to the first one
      setSymbol((cur) => (list.some((x) => x.symbol === cur) || !list.length ? cur : list[0].symbol))
    }).catch(() => {})
    const loadStatus = () => api('status').then(setStatus).catch(() => {})
    loadStatus()
    const id = setInterval(loadStatus, 15000)
    return () => clearInterval(id)
  }, [version])

  // expiries for the symbol
  useEffect(() => {
    setBoard(null)
    setExpiry(null)
    setError(null)
    if (replaying) return
    api('expiries', { symbol })
      .then((list) => {
        const up = list.filter((e) => e >= todayIST())
        const use = up.length ? up : list
        setExpiries(use)
        setExpiry(use[0] || null)
      })
      .catch((e) => setError(e.message))
  }, [symbol, version, status?.mode, replaying]) // reload when switching demo ↔ live

  // board polling every 5s
  const loadBoard = useCallback(async () => {
    if (!expiry) return
    try {
      const b = await api('board', { symbol, expiry })
      if (b.symbol !== symbol) return
      if (b.expiry !== expiry) {
        // backend swapped an unknown expiry for the nearest real one → resync the list
        api('expiries', { symbol }).then((list) => setExpiries(list.filter((e) => e >= todayIST()))).catch(() => {})
        setExpiry(b.expiry)
      }
      setBoard(b)
      setError(null)
    } catch (e) {
      setError(e.message)
    }
  }, [symbol, expiry])

  useEffect(() => {
    if (replaying) return
    setBoard((b) => (b && !b.replay && b.expiry === expiry && b.symbol === symbol ? b : null))
    loadBoard()
    const id = setInterval(loadBoard, 5000)
    return () => clearInterval(id)
  }, [loadBoard, replaying]) // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------------- replay ---------------- */
  const startReplay = async () => {
    try {
      const idx = await api('replay/index')
      setRIndex(idx)
      const days = daysFor(idx, symbol)
      const d = days.find((x) => x.sessions.some((s) => s.src === 'live')) || days[0]
      setBoard(null)
      setError(null)
      setReplay({ day: d?.day || null, expiry: d?.sessions[0]?.expiry || null, ts: 0, playing: false, speed: 60 })
    } catch (e) {
      setError(e.message)
    }
  }
  const exitReplay = () => { setReplay(null); setTimes([]); setBoard(null) }

  // switching symbol mid-replay: stay on the same day/time of day if that symbol was recorded then
  useEffect(() => {
    if (!replay) return
    const days = daysFor(rIndex, symbol)
    const day = days.find((d) => d.day === replay.day)
    if (day && day.sessions.some((s) => s.expiry === replay.expiry)) return
    const d = day || days[0]
    const shift = replay.ts && d && replay.day ? replay.ts + (Date.parse(d.day) - Date.parse(replay.day)) / 1000 : 0
    setReplay((r) => ({ ...r, day: d?.day || null, expiry: d?.sessions[0]?.expiry || null, ts: shift, playing: false }))
  }, [symbol, rIndex]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setTimes([])
    if (!replay?.day || !replay?.expiry) return
    let alive = true
    api('replay/times', { symbol, expiry: replay.expiry, day: replay.day })
      .then((t) => alive && setTimes(t))
      .catch((e) => alive && setError(e.message))
    return () => { alive = false }
  }, [symbol, replay?.day, replay?.expiry]) // eslint-disable-line react-hooks/exhaustive-deps

  const seq = useRef(0)
  useEffect(() => {
    if (!replay?.day || !replay?.expiry || !times.length) return
    const n = ++seq.current
    const ts = Math.max(replay.ts || 0, times[0])
    api('replay/board', { symbol, expiry: replay.expiry, day: replay.day, ts })
      .then((b) => { if (n === seq.current) { setBoard(b); setError(null) } })
      .catch((e) => n === seq.current && setError(e.message))
  }, [symbol, replay?.day, replay?.expiry, replay?.ts, times]) // eslint-disable-line react-hooks/exhaustive-deps

  const mode = status?.mode
  const statusLabel = mode === 'demo' ? 'Demo data' : status?.market_open && !(symbol === 'XAUT' && status?.markets?.XAUT?.open === false && !replaying) ? 'Live' : 'Market closed'
  const statusColor = mode === 'demo' ? 'var(--purple)' : statusLabel === 'Live' ? 'var(--green)' : 'var(--dim)'
  setAsOfDay(replaying ? replay.day : null) // DTE counts from the replayed day
  const rExpiries = replaying ? (rIndex.find((d) => d.day === replay.day)?.sessions || []).filter((s) => s.symbol === symbol).map((s) => s.expiry) : []
  const props = replaying
    ? { board, symbol, symbols, expiries: rExpiries, expiry: replay.expiry, setExpiry: (e) => setReplay((r) => ({ ...r, expiry: e, ts: 0, playing: false })) }
    : { board, symbol, expiries, expiry, setExpiry, symbols }

  // glass sheen follows the pointer on whichever card is hovered
  const onPointerMove = (e) => {
    const card = e.target.closest?.('.card')
    if (!card) return
    const r = card.getBoundingClientRect()
    card.style.setProperty('--mx', `${e.clientX - r.left}px`)
    card.style.setProperty('--my', `${e.clientY - r.top}px`)
  }
  const tone = board && NEEDS_BOARD.has(page) ? (board.totals.net_gex < 0 ? 'app-short' : 'app-long') : ''
  // gold's GEX is shown only while the gold market is open (Mon 04:30 IST to Sat 03:30 IST in winter, an hour earlier in summer)
  const gold = status?.markets?.XAUT
  const closedGold = symbol === 'XAUT' && gold && gold.open === false && !replaying
  const live = (mode === 'demo' || status?.market_open) && !closedGold

  return (
    <div className={`${tone} ${replaying ? 'replaying' : ''}`} style={{ height: '100%' }}>
      <div className="aurora"><i /><i /><i /></div>
      <div className="shell">
        <aside className="sidebar">
          <div className="brand"><span className="brand-mark" />GEX <span>Delta</span></div>
          {NAV.map(([group, items]) => (
            <div key={group}>
              <div className="nav-group caps">{group}</div>
              {items.map(([id, label, icon]) => (
                <button key={id} className={`nav-item ${page === id ? 'active' : ''}`} onClick={() => go(id)} title={label}>{icon}<span>{label}</span></button>
              ))}
            </div>
          ))}
          <div className="foot muted">Market-data tool, not investment advice.</div>
        </aside>
        <main className="main" onPointerMove={onPointerMove}>
          <div className="topbar">
            <div className="topbar-inner">
              <div className="pills">
                {symbols.map((s) => (
                  <button key={s.symbol} className={`pill ${symbol === s.symbol ? 'active' : ''}`} onClick={() => pickSymbol(s.symbol)}>{s.symbol}</button>
                ))}
              </div>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                <button className={`btn small replay-btn ${replaying ? 'on' : ''}`} onClick={replaying ? exitReplay : startReplay}
                  title={replaying ? 'Return to the live board' : 'Revisit a recorded session'}>
                  <span className="rw">⟲</span>{replaying ? 'Exit replay' : 'Replay'}
                </button>
                {replaying ? (
                  <span className="status"><span className="dot" style={{ background: 'var(--yellow)', color: 'var(--yellow)' }} />
                    {replay.day ? `${dayLong(replay.day)}${board?.replay ? ` · ${hhmm(board.ts)}` : ''}` : 'Replay'}</span>
                ) : (
                  <span className="status"><span className={`dot ${live ? 'live' : ''}`} style={{ background: statusColor, color: statusColor }} />{statusLabel}</span>
                )}
              </div>
            </div>
            {replaying && NEEDS_BOARD.has(page) && (
              <ReplayBar index={rIndex} symbol={symbol} replay={replay} setReplay={setReplay} times={times} onExit={exitReplay} />
            )}
          </div>
        {error && NEEDS_BOARD.has(page) && !closedGold && (
          <div className="page" style={{ paddingBottom: 0 }}>
            <div className="err-banner">
              {error}{' '}
              {/Delta|network|429/i.test(error) && <button className="btn small" onClick={() => go('integrations')}>Data source</button>}
            </div>
          </div>
        )}
          {NEEDS_BOARD.has(page) && !board && !error && !closedGold && (
            <div className="page"><div className="skeleton"><div style={{ height: 60, width: '45%' }} /><div /><div style={{ height: 380 }} /></div></div>
          )}
          <div className="view" key={`${page}-${symbol}`}>
            {board && !closedGold && page === 'dashboard' && <Dashboard {...props} />}
            {board && !closedGold && page === 'gex' && <GexPage {...props} />}
            {board && !closedGold && page === 'chart' && <ChartPage {...props} />}
            {board && !closedGold && page === 'scale' && <ScalePage board={board} />}
            {closedGold && NEEDS_BOARD.has(page) && (
              <div className="page" style={{ maxWidth: 760 }}>
                <div className="card closed-card">
                  <div className="scale-head big">Gold market is closed</div>
                  <div className="muted" style={{ fontSize: 16, margin: '8px 0 14px' }}>Gold GEX is shown only while gold trades. It reopens <b>{gold.reopens}</b>.</div>
                  <div className="scale-hint">Gold's week runs {gold.week}. BTC and ETH are available all week.</div>
                </div>
              </div>
            )}
            {page === 'calculator' && <Calculator {...props} />}
            {page === 'integrations' && <Integrations symbols={symbols} onSaved={() => setVersion((v) => v + 1)} />}
          </div>
        </main>
      </div>
    </div>
  )
}
