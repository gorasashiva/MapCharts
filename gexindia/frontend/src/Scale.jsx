import { useState } from 'react'
import { Flash } from './ui.jsx'
import { num, usd } from './lib.js'

// A balance scale: calls on the left pan, puts on the right. The heavier side sinks, the beam swings with a small
// overshoot when the numbers change (the board refreshes every few seconds).

const PIVOT = { x: 200, y: 62 }
const ARM = 138

function verdict(c, p) {
  const total = c + p
  if (!(total > 0)) return { tilt: 0, head: 'No gamma yet', hint: '', heavy: null, ratio: null }
  const diff = Math.abs(c - p) / total
  const heavy = c >= p ? 'Calls' : 'Puts'
  const light = c >= p ? 'puts' : 'calls'
  const ratio = Math.max(c, p) / Math.max(1e-9, Math.min(c, p))
  const word = diff < 0.03 ? null : diff < 0.1 ? 'slightly' : diff < 0.25 ? 'clearly' : 'heavily'
  const hint = diff < 0.03
    ? 'Neither side is in charge: no strong pull either way.'
    : heavy === 'Calls'
      ? 'Calls are heavier: dealers tend to lean against moves, so price is usually held in a range.'
      : 'Puts are heavier: dealers tend to chase moves, so a break can run further.'
  return {
    tilt: (c - p) / total,
    head: word ? `${heavy} ${word} outweigh ${light}` : 'Calls and puts are balanced',
    hint,
    heavy,
    ratio,
  }
}

function Pan({ x, y, color, blocks }) {
  return (
    <g className="scale-move" style={{ transform: `translate(${x}px, ${y}px)` }}>
      <line x1="0" y1="0" x2="-54" y2="64" stroke="#8a90a0" strokeWidth="1.4" />
      <line x1="0" y1="0" x2="54" y2="64" stroke="#8a90a0" strokeWidth="1.4" />
      {Array.from({ length: blocks }, (_, i) => (
        <rect key={i} className="scale-block" x={i % 2 ? 1 : -19} y={60 - (Math.floor(i / 2) + 1) * 11} width="18" height="9" rx="2.5"
          fill={color} opacity={0.95} style={{ animationDelay: `${i * 60}ms` }} />
      ))}
      <path d="M-62 64 Q0 92 62 64 Z" fill={color} fillOpacity="0.22" stroke={color} strokeWidth="2" />
      <circle cx="0" cy="0" r="4" fill="#cfd3dc" />
    </g>
  )
}

export function Scale({ board, compact = false }) {
  const [basis, setBasis] = useState('all') // all strikes | out-of-the-money only
  const t = board.totals
  const c = basis === 'otm' ? t.otm_call_gex : t.call_gex
  const p = basis === 'otm' ? t.otm_put_gex : t.put_gex
  const v = verdict(c, p)
  const total = c + p
  const callShare = total > 0 ? c / total : 0.5

  // beam angle: a 25% gap between the sides already tips it about halfway; clockwise = right (puts) down
  const deg = -Math.max(-1, Math.min(1, v.tilt * 2)) * 17
  const th = (deg * Math.PI) / 180
  const dx = ARM * Math.cos(th), dy = ARM * Math.sin(th)
  const L = { x: PIVOT.x - dx, y: PIVOT.y - dy }
  const R = { x: PIVOT.x + dx, y: PIVOT.y + dy }
  const blocks = (share) => Math.max(1, Math.min(6, Math.round(share * 10)))

  const oiC = board.strikes.reduce((a, s) => a + (s.call_oi || 0), 0)
  const oiP = board.strikes.reduce((a, s) => a + (s.put_oi || 0), 0)
  const open = board.session?.find((x) => x.call_gex != null && x.put_gex != null && x.call_gex + x.put_gex > 0)
  const openShare = open ? open.call_gex / (open.call_gex + open.put_gex) : null
  const moved = openShare == null || basis === 'otm' ? null : (callShare - openShare) * 100

  // the worked calculation is shown only when one side is at least twice the other
  const calc = v.ratio && v.ratio >= 2 && (
    <div className="scale-calc">
      <b>Scale calculation:</b> {v.heavy} {usd(Math.max(c, p))} ÷ {v.heavy === 'Calls' ? 'Puts' : 'Calls'} {usd(Math.min(c, p))} = <b>{v.ratio.toFixed(2)}×</b>.
      {' '}{v.heavy} outweigh {v.heavy === 'Calls' ? 'puts' : 'calls'} by {v.ratio >= 3 ? 'more than 3×' : '2× or more'}: {v.heavy === 'Calls' ? 'one-sided call positioning, the strongest range-holding pull' : 'one-sided put positioning, the strongest case for a move that runs'}.
    </div>
  )

  const svg = (
    <svg viewBox="0 0 400 250" className="scale-svg" role="img" aria-label={`${v.head}`}>
      <defs>
        <linearGradient id="scaleBeam" x1="0" x2="1"><stop offset="0" stopColor="#3ddc97" /><stop offset="0.5" stopColor="#dfe3ec" /><stop offset="1" stopColor="#ff5d6c" /></linearGradient>
      </defs>
      <path d="M150 232 L250 232 L232 214 L168 214 Z" fill="#1c2030" stroke="#3a4054" />
      <rect x="194" y={PIVOT.y} width="12" height="152" rx="5" fill="#2a3042" stroke="#3a4054" />
      <g className="scale-move" style={{ transform: `rotate(${deg}deg)`, transformOrigin: `${PIVOT.x}px ${PIVOT.y}px` }}>
        <rect x={PIVOT.x - ARM} y={PIVOT.y - 4} width={ARM * 2} height="8" rx="4" fill="url(#scaleBeam)" />
        <circle cx={PIVOT.x - ARM} cy={PIVOT.y} r="5" fill="#cfd3dc" />
        <circle cx={PIVOT.x + ARM} cy={PIVOT.y} r="5" fill="#cfd3dc" />
      </g>
      <Pan x={L.x} y={L.y} color="#3ddc97" blocks={blocks(callShare)} />
      <Pan x={R.x} y={R.y} color="#ff5d6c" blocks={blocks(1 - callShare)} />
      <circle cx={PIVOT.x} cy={PIVOT.y} r="9" fill="#e9ecf3" stroke="#3a4054" strokeWidth="2" />
    </svg>
  )

  const sides = (
    <div className="scale-sides">
      <div className="side call"><span>Calls</span><b><Flash value={usd(c)} /></b><em>{(callShare * 100).toFixed(1)}%</em></div>
      <div className="side put"><span>Puts</span><b><Flash value={usd(p)} /></b><em>{((1 - callShare) * 100).toFixed(1)}%</em></div>
    </div>
  )

  if (compact) {
    return (
      <div className="card scale-card compact">
        <div className="scale-art">{svg}</div>
        <div className="scale-text">
          <div className="scale-head"><Flash value={v.head} /></div>
          <div className="scale-ratio"><Flash value={v.ratio ? `${v.ratio.toFixed(2)} : 1` : '—'} /> <span className="muted">{v.heavy ? `${v.heavy.toLowerCase()} to ${v.heavy === 'Calls' ? 'puts' : 'calls'}` : ''}</span></div>
          {sides}
        </div>
        <div className="scale-basis">
          {[['all', 'All strikes'], ['otm', 'OTM only']].map(([k, l]) => (
            <button key={k} className={`pill ${basis === k ? 'active' : ''}`} style={{ padding: '4px 10px', fontSize: 12 }} onClick={() => setBasis(k)}>{l}</button>
          ))}
        </div>
        {calc}
      </div>
    )
  }

  return (
    <div className="card scale-card">
      <div className="scale-top">
        <div>
          <div className="scale-head big"><Flash value={v.head} /></div>
          <div className="scale-ratio big"><Flash value={v.ratio ? `${v.ratio.toFixed(2)} : 1` : '—'} /> <span className="muted">{v.heavy ? `${v.heavy.toLowerCase()} to ${v.heavy === 'Calls' ? 'puts' : 'calls'} gamma` : ''}</span></div>
        </div>
        <div className="pills">
          {[['all', 'All strikes'], ['otm', 'OTM only']].map(([k, l]) => (
            <button key={k} className={`pill ${basis === k ? 'active' : ''}`} onClick={() => setBasis(k)}>{l}</button>
          ))}
        </div>
      </div>
      <div className="scale-art big">{svg}</div>
      {sides}
      {calc}
      <div className="scale-hint">{v.hint}</div>
      <div className="scale-facts">
        <div><span className="muted">Open interest</span><b>{num(oiC, oiC < 100 ? 1 : 0)} calls vs {num(oiP, oiP < 100 ? 1 : 0)} puts</b><em>{oiC > 0 && oiP > 0 ? `${(Math.max(oiC, oiP) / Math.min(oiC, oiP)).toFixed(2)} : 1 ${oiC >= oiP ? 'calls' : 'puts'}` : '—'}</em></div>
        <div><span className="muted">Since the day began</span><b>{moved == null ? '—' : `${moved >= 0 ? 'calls' : 'puts'} gained ${Math.abs(moved).toFixed(1)} points of the weight`}</b></div>
        <div><span className="muted">Gamma flips at</span><b>{board.levels.hvl ? num(board.levels.hvl, 2) : '—'}</b><em>{board.levels.hvl ? (board.spot >= board.levels.hvl ? 'price is above it' : 'price is below it') : ''}</em></div>
      </div>
      <div className="muted" style={{ fontSize: 12, marginTop: 12 }}>Weight = gamma exposure (USD per 1% move). Updates with every board refresh, about every 5 seconds.</div>
    </div>
  )
}

export function ScalePage({ board }) {
  return (
    <div className="page" style={{ maxWidth: 760 }}>
      <h1 className="dash-title">Calls vs puts</h1>
      <Scale board={board} />
    </div>
  )
}
