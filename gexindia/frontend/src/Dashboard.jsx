import { dayLong, dte, hhmm, hhmmss, usd, num, sessionAt, todayIST } from './lib.js'
import { ExpiryNav, Flash, Gauge, LineChart } from './ui.jsx'

function LevelCard({ color, label, value, sub, touched }) {
  return (
    <div className="card level-card">
      <div className="bar" style={{ background: `linear-gradient(180deg, ${color}, ${color}55)`, color }} />
      <div>
        <div className="label">{label}{touched && <span className="touched">touched</span>}</div>
        <div><Flash value={value} className="val" /><span className="sub">{sub}</span></div>
      </div>
    </div>
  )
}

export function GaugeCard({ board }) {
  const t = board.totals
  const total = t.call_gex + t.put_gex || 1
  const callShare = t.call_gex / total
  const putTilt = t.net_gex < 0
  return (
    <div className="card gauge-card">
      <div className="gauge-wrap">
        <Gauge callShare={callShare} />
        <div className="gauge-center">
          <div className="gauge-big"><Flash value={usd(t.net_gex)} /></div>
          <div className="gauge-tilt">
            {putTilt ? 'Put-tilted' : 'Call-tilted'}
            <span className="dot" style={{ background: putTilt ? 'var(--red)' : 'var(--green)' }} />
          </div>
          <div className="gauge-legend">
            <span><i className="sq" style={{ background: 'var(--green)' }} />Calls</span>
            <span><i className="sq" style={{ background: 'var(--red)' }} />Puts</span>
            <b>{usd(t.call_gex)}</b>
            <b>{usd(t.put_gex)}</b>
            <span className="otm">OTM {usd(t.otm_call_gex)}</span>
            <span className="otm">OTM {usd(t.otm_put_gex)}</span>
          </div>
        </div>
      </div>
      <div className="gauge-name">GAMMA BALANCE</div>
      <div className="muted" style={{ fontSize: 18, marginTop: 10 }}>{board.symbol} · {dte(board.expiry)}DTE</div>
    </div>
  )
}

export function BalanceCard({ board, height = 230 }) {
  const t = board.totals
  const putsDom = t.put_gex > t.call_gex
  const pts = board.session.map((p) => ({ x: p.ts, y: p.net_gex }))
  if (pts.length && pts[pts.length - 1].x < board.ts) pts.push({ x: board.ts, y: t.net_gex })
  const isToday = board.session_day === todayIST()
  const total = t.call_gex + t.put_gex || 1
  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column' }}>
      <div className="balance-head">
        <div>
          <h3>Gamma balance · {board.replay ? dayLong(board.session_day).toLowerCase() : isToday ? 'today' : 'last session'}</h3>
          <div className="muted" style={{ fontSize: 17, marginTop: 14 }}>{hhmmss(board.ts)} IST · {board.replay ? 'replay' : 'latest'}</div>
        </div>
        <div className="dominant">
          <b className={putsDom ? 'red' : 'green'}>{putsDom ? 'Puts' : 'Calls'}</b>
          <span className="muted" style={{ fontSize: 17 }}>dominant</span>
        </div>
      </div>
      <div style={{ flex: 1, marginTop: 10 }}>
        <LineChart series={[{ points: pts, signed: true }]} height={height} yFmt={(v) => usd(v)} symmetric zero />
      </div>
      <div className="split">
        <div className="side">Calls<b>{usd(t.call_gex)}</b></div>
        <div className="track">
          <div style={{ flex: t.call_gex / total, background: 'var(--green)' }} />
          <div style={{ flex: t.put_gex / total, background: 'var(--red)' }} />
        </div>
        <div className="side" style={{ textAlign: 'right' }}>Puts<b>{usd(t.put_gex)}</b></div>
      </div>
    </div>
  )
}

function SinceOpen({ board }) {
  const t = board.totals
  const s = board.session
  const total = t.call_gex + t.put_gex || 1
  const putsPct = Math.round((t.put_gex / total) * 100)
  const lead = t.put_gex >= t.call_gex
  const note = board.replay ? `at ${hhmm(board.ts)}` : 'live'
  const change = (ago) => {
    if (!s.length) return null
    const base = ago == null ? s[0] : sessionAt(s, board.ts - ago) || s[0]
    return t.net_gex - base.net_gex
  }
  const rows = [['Since open', change(null)], ['Last 15m', change(900)], ['Last hour', change(3600)]]
  return (
    <div className="card">
      <div className="caps">Since open</div>
      <div className="row-line" style={{ borderBottom: 0, alignItems: 'flex-start' }}>
        <span>{board.replay ? 'Board' : 'Live board'}</span>
        <span style={{ textAlign: 'right' }}>
          <b>{lead ? `${putsPct}% puts` : `${100 - putsPct}% calls`}</b>{' '}
          <span className="dot" style={{ background: lead ? 'var(--red)' : 'var(--green)' }} />
          <div className="muted" style={{ fontSize: 16, marginTop: 6 }}>{lead ? 'puts' : 'calls'} lead by {usd(Math.abs(t.net_gex))}</div>
        </span>
      </div>
      {rows.map(([k, v]) => (
        <div className="row-line" key={k}>
          <span>{k}</span>
          <span>
            <Flash value={v == null ? '—' : usd(v, { sign: true })} className={`v ${v == null ? 'muted' : v >= 0 ? 'green' : 'red'}`} />
            <span className="note">{note}</span>
          </span>
        </div>
      ))}
    </div>
  )
}

function Building({ board, side }) {
  const spot = board.spot
  const list = board.strikes
    .filter((s) => (side === 'above' ? s.strike > spot : s.strike < spot))
    .map((s) => ({ ...s, d: (s.d15m_call || 0) + (s.d15m_put || 0) }))
    .filter((s) => s.d15m_call != null && s.d > 0)
    .sort((a, b) => b.d - a.d)
    .slice(0, 4)
  const hasHistory = board.builders['15m'].since != null
  return (
    <div className="card">
      <div className="caps">Building {side} (15 min)</div>
      {!hasHistory ? (
        <div className="empty-msg">Collecting history. Builders appear once the board has a few minutes of snapshots.</div>
      ) : list.length === 0 ? (
        <div className="empty-msg">No strike {side} price added gamma in the last 15 min.</div>
      ) : (
        <div style={{ marginTop: 10 }}>
          {list.map((s) => (
            <div className="builder" key={s.strike}>
              <div>
                <span className="k">{num(s.strike)}</span>
                <span className="muted" style={{ marginLeft: 12 }}>{num(Math.abs(s.strike - spot))} pts {side}</span>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div className="num green" style={{ fontSize: 20 }}>{usd(s.d, { sign: true })}</div>
                <div className="muted" style={{ fontSize: 13 }}>
                  call {usd(s.d15m_call, { sign: true })} · put {usd(s.d15m_put, { sign: true })}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export default function Dashboard({ board, expiries, expiry, setExpiry }) {
  const lv = board.levels
  const spot = board.spot
  const short = board.totals.net_gex < 0
  const cr = lv.call_resistance, ps = lv.put_support
  const touched = Object.fromEntries(board.ladder.map((l) => [l.name, l.touched]))
  const dist = (k) => {
    const d = k - spot
    return `${num(Math.abs(d))} pts ${d >= 0 ? 'above' : 'below'}`
  }
  return (
    <>
      <div className="glow" style={{
        background: short
          ? 'radial-gradient(ellipse 70% 60% at 50% 0%, rgba(150,40,60,0.28), transparent 70%), radial-gradient(ellipse 50% 40% at 20% 55%, rgba(120,30,50,0.18), transparent 70%)'
          : 'radial-gradient(ellipse 70% 60% at 50% 0%, rgba(40,140,90,0.24), transparent 70%), radial-gradient(ellipse 50% 40% at 20% 55%, rgba(30,110,80,0.14), transparent 70%)',
      }} />
      <div className="page" style={{ zIndex: 1 }}>
        <div className="dash-head">
          <h1 className="dash-title">
            {board.replay ? 'Gamma was leaning' : 'Gamma is leaning'} {short ? 'short' : 'long'}
            {board.replay && <span className="replay-chip">replay · {dayLong(board.session_day)} {hhmm(board.ts)}</span>}
          </h1>
          <div style={{ marginBottom: 22 }}>
            <ExpiryNav expiries={expiries} expiry={expiry} onChange={setExpiry} variant="box" />
          </div>
        </div>
        <div className="grid g3">
          <LevelCard color="#3ddc97" label="Call resistance" value={cr ? num(cr.strike) : '—'}
            sub={cr ? `gamma ${usd(cr.gex)} · ${dist(cr.strike)}` : 'no call gamma'} touched={touched['Call Resistance']} />
          <LevelCard color="#ffd166" label={`${board.symbol} now`} value={num(Math.round(spot))}
            sub={`last ${num(spot, 2)}${lv.hvl ? ` · HVL ${num(lv.hvl)}` : ''}`} />
          <LevelCard color="#ff5d6c" label="Put support" value={ps ? num(ps.strike) : '—'}
            sub={ps ? `gamma ${usd(ps.gex)} · ${dist(ps.strike)}` : 'no put gamma'} touched={touched['Put Support']} />
        </div>
        <div className="grid g-1-2" style={{ marginTop: 20 }}>
          <GaugeCard board={board} />
          <BalanceCard board={board} />
        </div>
        <div className="grid g3" style={{ marginTop: 20 }}>
          <SinceOpen board={board} />
          <Building board={board} side="above" />
          <Building board={board} side="below" />
        </div>
        <div className="footnote">
          Board polls every 5s · Delta Exchange option chains refresh every few seconds · gamma re-priced with Black-Scholes from each strike's IV ·
          levels are the biggest call / put gamma strikes · HVL is where net gamma flips sign
        </div>
      </div>
    </>
  )
}
