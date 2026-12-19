import { useEffect, useRef, useState } from 'react'
import { createChart, CrosshairMode, LineStyle } from 'lightweight-charts'
import { api, hhmm, usd, num } from './lib.js'
import { BalanceCard, GaugeCard } from './Dashboard.jsx'
import { GexChain, GexGraph } from './Gex.jsx'

const IST_OFFSET = 19800 // lightweight-charts renders UTC; shift epochs so the axis reads IST

function ema(data, n) {
  const k = 2 / (n + 1)
  let prev = null
  return data.map((c) => {
    prev = prev == null ? c.close : c.close * k + prev * (1 - k)
    return { time: c.time, value: +prev.toFixed(2) }
  })
}

// The Telegram bot's GEX posts, shown for 5 minutes in the chart's bottom-left corner
const SETUP_NAMES = { 'cr-break': 'closed below call wall', 'hvl-reject': 'rejected at HVL' }
function botAlertText(a) {
  const pts = (v) => `${v >= 0 ? '+' : '−'}${num(Math.abs(v), 2)}`
  if (a.type === 'idea') return `🔻 SELL idea · ${SETUP_NAMES[a.setup] ?? a.setup} ${num(a.level, 2)} · sell ${num(a.entry, 2)} · target ${num(a.target, 2)} · stop ${num(a.stop, 2)}`
  if (a.type === 'result') {
    const head = a.result === 'win' ? '✅ Target hit' : a.result === 'loss' ? '❌ Stop hit' : '➖ No target or stop in 60 min'
    return `${head} · ${SETUP_NAMES[a.setup] ?? a.setup} sell · ${pts(a.pts)} pts`
  }
  if (a.type === 'imbalance') {
    const calls = a.side === 'calls'
    return `⚖️ ${calls ? 'Calls' : 'Puts'} are ${Number(a.ratio).toFixed(1)}× ${calls ? 'puts' : 'calls'} · ${calls ? 'moves tend to slow, range between walls' : 'moves tend to speed up, levels break easier'}`
  }
  return null
}

export default function ChartPage({ board, symbol }) {
  const el = useRef(null)
  const chart = useRef(null)
  const series = useRef({})
  const lines = useRef([])
  const fitted = useRef(false)
  const [interval, setIntervalMin] = useState(() => Number(localStorage.getItem('candleInt')) || 5)
  const [showEma, setShowEma] = useState(true)
  const [dock, setDock] = useState(() => localStorage.getItem('dock') || 'none')
  const [legend, setLegend] = useState(null)
  const [info, setInfo] = useState('')
  const [err, setErr] = useState(null)
  const [dayOpen, setDayOpen] = useState(null)
  const [botAlerts, setBotAlerts] = useState([])

  // create chart once
  useEffect(() => {
    const c = createChart(el.current, {
      autoSize: true,
      layout: { background: { color: 'transparent' }, textColor: '#9aa1b0', fontFamily: 'Geist', fontSize: 12 },
      grid: { vertLines: { color: 'rgba(255,255,255,0.04)' }, horzLines: { color: 'rgba(255,255,255,0.04)' } },
      rightPriceScale: { borderColor: 'rgba(255,255,255,0.08)' },
      timeScale: { borderColor: 'rgba(255,255,255,0.08)', timeVisible: true, secondsVisible: false, rightOffset: 6 },
      crosshair: { mode: CrosshairMode.Normal },
    })
    series.current.candles = c.addCandlestickSeries({
      upColor: '#3ddc97', downColor: '#ff5d6c', borderVisible: false, wickUpColor: 'rgba(61,220,151,0.8)', wickDownColor: 'rgba(255,93,108,0.8)',
      priceLineColor: '#ffd166', priceLineStyle: LineStyle.Dotted,
    })
    series.current.ema9 = c.addLineSeries({ color: '#7c9bff', lineWidth: 1, priceLineVisible: false, crosshairMarkerVisible: false })
    series.current.ema21 = c.addLineSeries({ color: '#a78bfa', lineWidth: 1, priceLineVisible: false, crosshairMarkerVisible: false })
    c.subscribeCrosshairMove((p) => {
      const d = p?.seriesData?.get(series.current.candles)
      setLegend(d || null)
    })
    chart.current = c
    return () => { c.remove(); chart.current = null }
  }, [])

  // candles: live = last few sessions, polled; replay = that one session, cut at the replayed moment
  const replayDay = board.replay ? board.session_day : null
  const replayTs = board.replay ? board.ts : null
  const [raw, setRaw] = useState([])
  useEffect(() => {
    let alive = true
    fitted.current = false
    setRaw([])
    const load = async () => {
      try {
        const r = await api('candles', { symbol, interval, day: replayDay })
        if (alive) { setRaw(r); setErr(null) }
      } catch (e) {
        if (alive) setErr(e.message)
      }
    }
    load()
    const id = replayDay ? null : setInterval(load, 5000)
    return () => { alive = false; clearInterval(id) }
  }, [symbol, interval, replayDay])

  useEffect(() => {
    if (!chart.current) return
    const shown = replayTs ? raw.filter((c) => c.time <= replayTs) : raw
    const data = shown.map((c) => ({ ...c, time: c.time + IST_OFFSET }))
    series.current.candles.setData(data)
    series.current.ema9.setData(ema(data, 9))
    series.current.ema21.setData(ema(data, 21))
    if (!raw.length) return
    const opts = { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'Asia/Kolkata' }
    if (replayTs) {
      setInfo(`${interval}m candles · replay ${new Date(replayTs * 1000).toLocaleDateString('en-US', opts)} · to ${hhmm(replayTs)}`)
    } else {
      const last = new Date(raw[raw.length - 1].time * 1000)
      const sessions = new Set(raw.map((c) => new Date(c.time * 1000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }))).size
      setInfo(`${interval}m candles · ${last.toLocaleDateString('en-US', opts)} · ${sessions} sessions`)
    }
    if (!fitted.current) {
      // replay: frame the whole session so candles fill in left → right as it plays
      const n = raw.length
      chart.current.timeScale().setVisibleLogicalRange(
        replayTs ? { from: -2, to: n + 6 } : { from: Math.max(0, n - Math.round(360 / interval) - 5), to: n + 6 })
      fitted.current = true
    }
  }, [raw, replayTs, interval])

  useEffect(() => {
    series.current.ema9?.applyOptions({ visible: showEma })
    series.current.ema21?.applyOptions({ visible: showEma })
  }, [showEma])

  // gold's day open (6 pm New York = 04:30 IST in winter, 03:30 IST in summer); the server works the daylight saving out
  useEffect(() => {
    setDayOpen(null)
    if (board.replay) return undefined
    let alive = true
    const load = () => api('dayopen', { symbol }).then((d) => alive && setDayOpen(d)).catch(() => {})
    load()
    const id = setInterval(load, 60000)
    return () => { alive = false; clearInterval(id) }
  }, [symbol, board.replay])

  // Telegram posts from the last 5 minutes (live only)
  useEffect(() => {
    setBotAlerts([])
    if (board.replay) return undefined
    let alive = true
    const load = () => api('bot-alerts', { symbol, minutes: 5 }).then((d) => alive && setBotAlerts(d)).catch(() => {})
    load()
    const id = setInterval(load, 15000)
    return () => { alive = false; clearInterval(id) }
  }, [symbol, board.replay])

  // level lines
  useEffect(() => {
    const s = series.current.candles
    if (!s || !board) return
    lines.current.forEach((l) => s.removePriceLine(l))
    lines.current = []
    const lv = board.levels
    const add = (price, color, title, style = LineStyle.Solid) =>
      lines.current.push(s.createPriceLine({ price, color, lineWidth: 2, lineStyle: style, axisLabelVisible: true, title }))
    if (lv.call_resistance) add(lv.call_resistance.strike, '#3ddc97', `CR ${usd(lv.call_resistance.gex)}`)
    if (lv.put_support) add(lv.put_support.strike, '#ff5d6c', `PS ${usd(lv.put_support.gex)}`)
    if (lv.hvl) add(lv.hvl, '#ffd166', 'HVL', LineStyle.Dashed)
    if (dayOpen) add(dayOpen.price, '#7cc4ff', `Day open ${dayOpen.ist}`, LineStyle.Dotted)
  }, [board, dayOpen])

  const pickInterval = (v) => { localStorage.setItem('candleInt', v); setIntervalMin(v) }
  const pickDock = (v) => { localStorage.setItem('dock', v); setDock(v) }

  // Room to run: negative gamma → distance to the next level below; positive → next level above.
  const neg = board.totals.regime === 'negative'
  const above = board.ladder.filter((l) => l.level > board.spot) // sorted high → low
  const below = board.ladder.filter((l) => l.level < board.spot)
  const nearestAbove = above[above.length - 1]
  const nearestBelow = below[0]
  const target = neg ? nearestBelow : nearestAbove
  const pts = target ? Math.abs(target.level - board.spot) : null
  const fill = pts != null ? Math.min(28, Math.round((pts / (board.step * 8)) * 28)) : 0
  const col = neg ? '#ff5d6c' : '#3ddc97'
  const up = legend ? legend.close >= legend.open : true

  return (
    <div className="page" style={{ maxWidth: 'none' }}>
      <div className="chart-shell">
        <div className="chart-toolbar">
          <select value={interval} onChange={(e) => pickInterval(Number(e.target.value))}>
            {[1, 3, 5, 15, 30, 60].map((v) => <option key={v} value={v}>{v === 60 ? '1h' : `${v}m`}</option>)}
          </select>
          <button className="btn small" onClick={() => setShowEma(!showEma)}>＋ Indicators {showEma ? '· EMA 9/21' : ''}</button>
          <span className="muted">{info}</span>
          <span style={{ flex: 1 }} />
          <span className="muted" style={{ fontSize: 13 }}>Dock</span>
          <div className="pills">
            {[['none', 'Chart only'], ['net', 'Net Gamma'], ['chain', 'GEX Chain'], ['graph', 'GEX Graph']].map(([k, l]) => (
              <button key={k} className={`pill ${dock === k ? 'active' : ''}`} style={{ padding: '5px 12px', fontSize: 13 }} onClick={() => pickDock(k)}>{l}</button>
            ))}
          </div>
          <button className="btn small" onClick={() => chart.current?.timeScale().fitContent()}>⟲ fit</button>
        </div>
        {dayOpen && (() => {
          const diff = board.spot - dayOpen.price
          const pct = (diff / dayOpen.price) * 100
          const upDay = diff >= 0
          return (
            <div className="dayopen-strip">
              <div><span className="muted">Day open</span><b>{num(dayOpen.price, 2)}</b></div>
              <div><span className="muted">Opened</span><b>{dayOpen.ist} IST</b><em>{dayOpen.label}</em></div>
              <div><span className="muted">Now</span><b>{num(board.spot, 2)}</b></div>
              <div><span className="muted">Since open</span><b className={upDay ? 'green' : 'red'}>{upDay ? '+' : '−'}{num(Math.abs(diff), 2)} ({upDay ? '+' : '−'}{Math.abs(pct).toFixed(2)}%)</b><em>{upDay ? 'trading above the open' : 'trading below the open'}</em></div>
            </div>
          )
        })()}
        {err && <div className="err-banner" style={{ margin: 12 }}>Candles: {err}</div>}
        <div className="chart-body">
          <div className="chart-area">
            <div ref={el} style={{ position: 'absolute', inset: 0 }} />
            <div className="legend">
              <div className="muted">{symbol} · {interval}m · IST</div>
              {legend && (
                <div className={up ? 'green' : 'red'}>
                  <span className="muted">O</span> {num(legend.open, 2)} <span className="muted">H</span> {num(legend.high, 2)}{' '}
                  <span className="muted">L</span> {num(legend.low, 2)} <span className="muted">C</span> {num(legend.close, 2)}
                </div>
              )}
              {showEma && <div><span style={{ color: '#7c9bff' }}>EMA 9</span> · <span style={{ color: '#a78bfa' }}>EMA 21</span></div>}
              {target && <div style={{ color: col }}>Room to Run · {target.name} {num(target.level)} · {num(pts, 1)} pts</div>}
            </div>
            <div className="rtr">
              <div className="caps" style={{ fontSize: 11 }}>Room to run <span style={{ color: col, marginLeft: 6, padding: '1px 6px', background: neg ? 'rgba(255,93,108,0.15)' : 'rgba(61,220,151,0.15)', borderRadius: 4 }}>{neg ? '−GEX' : '+GEX'}</span></div>
              <div className="big">{pts != null ? num(pts, 1) : '—'} <span className="caps" style={{ fontSize: 11 }}>pts</span></div>
              <div className="ticks">{Array.from({ length: 28 }, (_, i) => <i key={i} style={i < fill ? { background: col } : undefined} />)}</div>
              <div style={{ fontSize: 14 }}>{target ? <>{neg ? '▼' : '▲'} {target.name} <b style={{ color: col }}>{num(target.level)}</b></> : 'no level beyond price'}</div>
            </div>
            {nearestAbove && (
              <div className="badge" style={{ top: 186 }}>▲ {above.length} above · {nearestAbove.name} <b>{num(nearestAbove.level)}</b></div>
            )}
            {botAlerts.length > 0 && (
              <div className="bot-alerts">
                {botAlerts.slice(0, 3).map((a) => {
                  const text = botAlertText(a)
                  return text && (
                    <div key={`${a.type}|${a.key}`} className={`bot-alert bot-alert-${a.type}`} title={`Sent to Telegram ${new Date(Date.now() - a.age_s * 1000).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata' })} IST · disappears after 5 min`}>
                      {text}<span className="muted"> · {a.age_s < 60 ? 'just now' : `${Math.floor(a.age_s / 60)}m ago`}</span>
                    </div>
                  )
                })}
              </div>
            )}
            {nearestBelow && (
              <div className="badge" style={{ bottom: 40 }}>▼ {below.length} below · {nearestBelow.name} <b>{num(nearestBelow.level)}</b></div>
            )}
          </div>
          {dock !== 'none' && (
            <div className="dock">
              {dock === 'net' && (
                <div className="grid" style={{ padding: 14 }}>
                  <GaugeCard board={board} />
                  <BalanceCard board={board} height={180} />
                </div>
              )}
              {dock === 'chain' && <GexChain board={board} compact />}
              {dock === 'graph' && <GexGraph board={board} compact />}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
