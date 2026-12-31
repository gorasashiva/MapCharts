// Draws a signal scene onto a 2D canvas: header, candles, entry / stop / target lines with price tags, the
// indicator's own overlay (EMA ribbon, footprint ladder + delta strip, 1H/4H block boxes) and a plain-English
// footer. Written against the standard CanvasRenderingContext2D so the bot can use @napi-rs/canvas on the server.

import type { Alert, Scene, Tone } from './types.ts'
import { SYMBOL_INFO } from './types.ts'

export const IMAGE_W = 1280
export const IMAGE_H = 720

const PAL = {
  bgTop: '#0b1322',
  bgBottom: '#070c16',
  panel: '#0e1729',
  grid: '#1a2539',
  text: '#e4ebf6',
  dim: '#8494ad',
  up: '#26c281',
  down: '#ef4f5b',
  entry: '#f4c542',
  stop: '#ef4f5b',
  target: '#26c281',
  info: '#6aa9ff',
  neutral: '#93a1b8',
  long: '#26c281',
  short: '#ef4f5b',
}
const SANS = '"DejaVu Sans", "Helvetica Neue", Arial, sans-serif'
const MONO = '"DejaVu Sans Mono", Menlo, Consolas, monospace'

const toneColor = (t: Tone): string => PAL[t]

function rgba(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`
}

function niceStep(raw: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(raw)))
  const f = raw / p
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p
}

function fmtAxis(p: number, decimals: number): string {
  return p.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

/** A filled pill with centred text; returns its width. */
function pill(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, fill: string, fg: string, font: string, padX = 10, h = 26, align: 'left' | 'right' = 'left'): number {
  ctx.font = font
  const w = ctx.measureText(text).width + padX * 2
  const px = align === 'left' ? x : x - w
  roundRect(ctx, px, y, w, h, 6)
  ctx.fillStyle = fill
  ctx.fill()
  ctx.fillStyle = fg
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  ctx.fillText(text, px + padX, y + h / 2 + 1)
  return w
}

const FOOTER: Record<Alert['kind'], string> = {
  indibot: 'Blue ribbon = EMA 5–34 (grey when bearish) · purple = EMA 200 · shaded boxes: red = risk to the stop, green = reward to the last target',
  eagle: 'BUY / SELL = the bar that confirmed the swing, where you can act · dotted line = the swing itself · red box = risk to the stop, green box = reward to TP5',
  footprint: 'Right panel: buy (green) vs sell (red) volume at each price in the signal bar · strip below: bar delta (buy − sell) · blue box = signal bar range',
  block: 'Shaded box = the 1H/4H block: where the 1H and 4H highs (or lows) lined up · dashed lines = the two aligned levels · fainter box = the other side',
  rzarrow: 'Bulb and arrow MTF · Reversal Zone + arrow trade',
  bulbmtf: 'Bulb and arrow MTF · lines = each timeframe\'s bulb / Reversal Zone price (4H, 3H, 2H, 1H), as on the chart indicator',
  bigtrades: 'Big trades (cumulative), as on the chart indicator',
  fire: 'Fire histogram: grey = rising, red = falling',
}

export interface DrawMeta {
  alert: Pick<Alert, 'kind' | 'symbol' | 'side' | 'headline' | 'time'>
  timeLabel: string
}

export function drawScene(ctx: CanvasRenderingContext2D, W: number, H: number, scene: Scene, meta: DrawMeta): void {
  const { alert } = meta
  const info = SYMBOL_INFO[alert.symbol]
  const candles = scene.candles

  // ---- background -------------------------------------------------------------------------------------------
  const bg = ctx.createLinearGradient(0, 0, 0, H)
  bg.addColorStop(0, PAL.bgTop)
  bg.addColorStop(1, PAL.bgBottom)
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, W, H)

  // ---- header -----------------------------------------------------------------------------------------------
  const headerH = 74
  const sideColor = alert.side > 0 ? PAL.long : alert.side < 0 ? PAL.short : alert.headline.includes('SUPPORT') || alert.headline.includes('BOTTOM') ? PAL.long : alert.headline.includes('RESISTANCE') || alert.headline.includes('TOP') ? PAL.short : PAL.info
  let hx = 20
  if (alert.side !== 0) hx += pill(ctx, alert.side > 0 ? 'BUY' : 'SELL', hx, 17, sideColor, '#ffffff', `bold 26px ${SANS}`, 16, 40) + 14
  else if (alert.kind === 'bulbmtf') {
    const top = alert.headline.includes('TOP')
    hx += pill(ctx, top ? 'ALL TOPS' : 'ALL BOTTOMS', hx, 17, top ? PAL.short : PAL.long, '#ffffff', `bold 24px ${SANS}`, 14, 40) + 14
  } else if (alert.kind === 'block') {
    // a block has no direction of its own: tag it as the zone it is
    const support = alert.headline.includes('SUPPORT')
    hx += pill(ctx, support ? 'SUPPORT' : 'RESISTANCE', hx, 17, support ? PAL.long : PAL.short, '#ffffff', `bold 24px ${SANS}`, 14, 40) + 14
  }
  ctx.fillStyle = PAL.text
  ctx.font = `bold 28px ${SANS}`
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  const title = `${info.name}  ·  ${scene.tfLabel}`
  ctx.fillText(title, hx, 37)
  hx += ctx.measureText(title).width + 18
  ctx.fillStyle = sideColor
  ctx.font = `bold 20px ${SANS}`
  ctx.fillText(alert.headline.replace(/^(BUY|SELL) · /, ''), hx, 38)
  ctx.textAlign = 'right'
  ctx.fillStyle = PAL.dim
  ctx.font = `16px ${SANS}`
  ctx.fillText(meta.timeLabel, W - 20, 28)
  ctx.fillStyle = PAL.dim
  ctx.font = `bold 14px ${SANS}`
  ctx.fillText('CandL signals', W - 20, 52)
  ctx.strokeStyle = PAL.grid
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(0, headerH)
  ctx.lineTo(W, headerH)
  ctx.stroke()

  // ---- layout -----------------------------------------------------------------------------------------------
  const footerH = 40
  const timeAxisH = 26
  const deltaH = scene.deltas ? 92 : 0
  const axisW = 96
  const ladderW = scene.ladder ? 270 : 0
  const x0 = 16
  const x1 = W - axisW - ladderW - (ladderW ? 14 : 4)
  const y0 = headerH + 14
  const y1 = H - footerH - timeAxisH - deltaH - (deltaH ? 8 : 0)
  const extPx = 200 // empty strip on the right, reserved for the level tags
  const n = candles.length
  if (n < 2) return
  const step = candles[1].time - candles[0].time
  const slot = (x1 - x0 - extPx) / n
  const xAt = (t: number): number => x0 + ((t - candles[0].time) / step + 0.5) * slot
  const xClamp = (t: number): number => Math.max(x0, Math.min(x1, xAt(t)))

  // ---- price range ------------------------------------------------------------------------------------------
  let lo = Infinity
  let hi = -Infinity
  for (const c of candles) {
    lo = Math.min(lo, c.low)
    hi = Math.max(hi, c.high)
  }
  const candleSpan = hi - lo || 1
  // levels extend the view only while the candles keep most of the height
  const extra = [...scene.lines.map((l) => l.price), ...scene.boxes.flatMap((b) => [b.top, b.bottom])].sort((a, b) => Math.abs(a - (hi + lo) / 2) - Math.abs(b - (hi + lo) / 2))
  for (const p of extra) {
    const nlo = Math.min(lo, p)
    const nhi = Math.max(hi, p)
    if (nhi - nlo <= candleSpan * 2.4) {
      lo = nlo
      hi = nhi
    }
  }
  const pad = (hi - lo) * 0.07
  lo -= pad
  hi += pad
  const yAt = (p: number): number => y1 - ((p - lo) / (hi - lo)) * (y1 - y0)
  const inView = (p: number): boolean => p >= lo && p <= hi

  // panel + grid
  roundRect(ctx, x0 - 6, y0 - 6, x1 - x0 + 12, y1 - y0 + 12, 8)
  ctx.fillStyle = PAL.panel
  ctx.fill()
  const gstep = niceStep((hi - lo) / 6)
  ctx.font = `14px ${MONO}`
  ctx.textBaseline = 'middle'
  for (let p = Math.ceil(lo / gstep) * gstep; p <= hi; p += gstep) {
    const y = yAt(p)
    ctx.strokeStyle = PAL.grid
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(x0, y)
    ctx.lineTo(x1, y)
    ctx.stroke()
    ctx.fillStyle = PAL.dim
    ctx.textAlign = 'left'
    ctx.fillText(fmtAxis(p, info.decimals), x1 + 10, y)
  }

  // clip the drawing to the plot
  ctx.save()
  ctx.beginPath()
  ctx.rect(x0 - 2, y0 - 4, x1 - x0 + 4, y1 - y0 + 8)
  ctx.clip()

  // highlight the signal bar
  if (scene.highlightTime !== undefined) {
    const hxm = xAt(scene.highlightTime)
    ctx.fillStyle = rgba('#ffffff', 0.06)
    ctx.fillRect(hxm - slot / 2, y0 - 4, slot, y1 - y0 + 8)
  }

  // boxes (zones / risk / reward); their names are drawn after the candles so nothing covers them
  const boxLabels: { text: string; x: number; y: number; fill: string }[] = []
  for (const b of scene.boxes) {
    const bx0 = xClamp(b.t0) - slot / 2
    const bx1 = b.t1 === null ? x1 : xClamp(b.t1) + slot / 2
    let top = Math.min(yAt(b.top), y1)
    let bot = Math.max(yAt(b.bottom), y0)
    const col = toneColor(b.tone)
    const zone = b.tone !== 'stop' && b.tone !== 'target'
    // a zone that is only a point or two tall still needs a visible body
    if (zone && Math.abs(bot - top) < 12) {
      const mid = (top + bot) / 2
      top = mid - 6
      bot = mid + 6
    }
    const a = b.faint ? 0.08 : zone ? 0.22 : 0.1
    ctx.fillStyle = rgba(col, a)
    ctx.fillRect(bx0, Math.min(top, bot), Math.max(1, bx1 - bx0), Math.abs(bot - top))
    if (zone) {
      ctx.strokeStyle = rgba(col, b.faint ? 0.4 : 0.95)
      ctx.lineWidth = b.faint ? 1 : 2
      ctx.strokeRect(bx0, Math.min(top, bot), Math.max(1, bx1 - bx0), Math.abs(bot - top))
      if (b.label) {
        // name the zone to its left, level with it, so the level tags on the right never cover the name
        ctx.font = `bold 13px ${SANS}`
        const w = ctx.measureText(b.label).width + 16
        const midY = (top + bot) / 2 - 10
        const fits = bx0 - w - 8 >= x0 + 4
        const lx = fits ? bx0 - w - 8 : bx0 + 4
        const ly = fits ? midY : Math.min(top, bot) - 24 < y0 ? Math.max(top, bot) + 4 : Math.min(top, bot) - 24
        boxLabels.push({ text: b.label, x: lx, y: ly, fill: rgba(col, b.faint ? 0.7 : 0.95) })
      }
    }
  }

  // vertical markers
  for (const v of scene.vlines) {
    const x = xAt(v.t)
    if (x < x0 || x > x1) continue
    ctx.setLineDash([3, 5])
    ctx.strokeStyle = rgba(toneColor(v.tone), 0.8)
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(x, y0)
    ctx.lineTo(x, y1)
    ctx.stroke()
    ctx.setLineDash([])
    // name the line at the top, on the side with more room
    ctx.font = `bold 12px ${SANS}`
    const lw = ctx.measureText(v.label).width + 14
    pill(ctx, v.label, x + lw + 6 > x1 ? x - lw - 4 : x + 4, y0 + 2, rgba(toneColor(v.tone), 0.85), '#06101c', `bold 12px ${SANS}`, 7, 20)
  }

  // EMA ribbon and other series
  for (const s of scene.series) {
    ctx.strokeStyle = s.color
    ctx.lineWidth = s.width
    ctx.beginPath()
    let started = false
    s.values.forEach((v, i) => {
      if (v === null || !Number.isFinite(v)) return
      const x = x0 + (i + 0.5) * slot
      const y = yAt(v)
      if (!started) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
      started = true
    })
    ctx.stroke()
  }

  // candles
  const bodyW = Math.max(2, slot * 0.68)
  candles.forEach((c, i) => {
    const x = x0 + (i + 0.5) * slot
    const up = c.close >= c.open
    const col = up ? PAL.up : PAL.down
    ctx.strokeStyle = col
    ctx.lineWidth = Math.max(1, slot * 0.1)
    ctx.beginPath()
    ctx.moveTo(x, yAt(c.high))
    ctx.lineTo(x, yAt(c.low))
    ctx.stroke()
    const top = yAt(Math.max(c.open, c.close))
    const bot = yAt(Math.min(c.open, c.close))
    ctx.fillStyle = col
    ctx.fillRect(x - bodyW / 2, top, bodyW, Math.max(1.5, bot - top))
  })

  // zone names that would sit on top of each other (two blocks at nearly the same price) are stacked
  boxLabels.sort((a, b) => a.y - b.y)
  for (let i = 1; i < boxLabels.length; i++) {
    const prev = boxLabels[i - 1]
    if (Math.abs(boxLabels[i].x - prev.x) < 240 && boxLabels[i].y - prev.y < 24) boxLabels[i].y = prev.y + 24
  }
  for (const l of boxLabels) pill(ctx, l.text, l.x, l.y, l.fill, '#06101c', `bold 13px ${SANS}`, 8, 20)

  // level lines
  const tags: { y: number; text: string; color: string; clipped: 0 | 1 | -1 }[] = []
  for (const l of scene.lines) {
    const col = toneColor(l.tone)
    let y = yAt(l.price)
    let clipped: 0 | 1 | -1 = 0
    if (!inView(l.price)) {
      clipped = l.price > hi ? 1 : -1
      y = clipped > 0 ? y0 + 10 : y1 - 10
    } else {
      const lx0 = l.from !== undefined ? xClamp(l.from) : x0
      ctx.strokeStyle = col
      ctx.lineWidth = l.tone === 'entry' ? 2.4 : 2
      ctx.setLineDash(l.dashed || l.tone === 'neutral' || l.tone === 'info' ? [7, 6] : [])
      ctx.beginPath()
      ctx.moveTo(lx0, y)
      ctx.lineTo(x1, y)
      ctx.stroke()
      ctx.setLineDash([])
    }
    tags.push({ y, text: `${l.label}  ${fmtAxis(l.price, info.decimals)}`, color: col, clipped })
  }
  ctx.restore()

  // level tags on the right edge, nudged apart so none overlap
  const shown = tags.filter((t) => t.clipped === 0).sort((a, b) => a.y - b.y)
  for (let i = 1; i < shown.length; i++) if (shown[i].y - shown[i - 1].y < 25) shown[i].y = shown[i - 1].y + 25
  for (const t of shown) pill(ctx, t.text, x1 - 4, Math.min(y1 - 13, Math.max(y0 - 2, t.y - 13)), t.color, '#06101c', `bold 15px ${MONO}`, 8, 26, 'right')
  // levels beyond the chart's price range: one summary tag per side instead of a pile of overlapping tags
  for (const dir of [1, -1] as const) {
    const off = tags.filter((t) => t.clipped === dir)
    if (!off.length) continue
    const text = `${dir > 0 ? '▲' : '▼'} off chart: ${off.map((t) => t.text.replace(/\s+/g, ' ')).join(' · ')}`
    pill(ctx, text, x1 - 4, dir > 0 ? y0 - 2 : y1 - 26, rgba(PAL.target, 0.9), '#06101c', `bold 13px ${MONO}`, 8, 24, 'right')
  }

  // markers (BUY / SELL tags on the signal bar)
  for (const m of scene.markers) {
    const x = xAt(m.t)
    if (x < x0 || x > x1) continue
    const col = toneColor(m.tone)
    const below = m.pos === 'below'
    const y = yAt(m.price) + (below ? 14 : -14)
    ctx.fillStyle = col
    ctx.beginPath()
    ctx.moveTo(x, yAt(m.price) + (below ? 4 : -4))
    ctx.lineTo(x - 8, y + (below ? 4 : -4))
    ctx.lineTo(x + 8, y + (below ? 4 : -4))
    ctx.closePath()
    ctx.fill()
    pill(ctx, m.text, x - 24, below ? y + 6 : y - 32, col, '#ffffff', `bold 17px ${SANS}`, 9, 26)
  }

  // last price tag
  const lastC = candles[n - 1].close
  if (inView(lastC)) pill(ctx, fmtAxis(lastC, info.decimals), x1 + 4, yAt(lastC) - 12, '#2b3a55', PAL.text, `bold 14px ${MONO}`, 6, 24)

  // time axis
  const ay = H - footerH - timeAxisH + 4
  ctx.fillStyle = PAL.dim
  ctx.font = `13px ${SANS}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'top'
  const every = Math.max(1, Math.ceil(135 / slot)) // labels at least ~135px apart
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })
  for (let i = Math.max(1, Math.floor(every / 2)); i < n; i += every) ctx.fillText(f.format(new Date(candles[i].time)).replace(',', ''), x0 + (i + 0.5) * slot, ay)
  ctx.textAlign = 'right'
  ctx.fillText('IST', x1, ay + 16)

  // ---- delta strip -----------------------------------------------------------------------------------------
  if (scene.deltas) {
    const dy0 = y1 + 8
    const dy1 = dy0 + deltaH
    roundRect(ctx, x0 - 6, dy0 - 2, x1 - x0 + 12, deltaH + 4, 6)
    ctx.fillStyle = PAL.panel
    ctx.fill()
    const maxD = Math.max(1e-9, ...scene.deltas.map((d) => Math.abs(d)))
    const mid = (dy0 + dy1) / 2
    ctx.strokeStyle = PAL.grid
    ctx.beginPath()
    ctx.moveTo(x0, mid)
    ctx.lineTo(x1, mid)
    ctx.stroke()
    scene.deltas.forEach((d, i) => {
      const x = x0 + (i + 0.5) * slot
      const h = (Math.abs(d) / maxD) * (deltaH / 2 - 8)
      const isSig = scene.highlightTime !== undefined && candles[i].time === scene.highlightTime
      ctx.fillStyle = d >= 0 ? PAL.up : PAL.down
      ctx.globalAlpha = isSig ? 1 : 0.7
      ctx.fillRect(x - bodyW / 2, d >= 0 ? mid - h : mid, bodyW, Math.max(1, h))
      ctx.globalAlpha = 1
    })
    ctx.fillStyle = PAL.dim
    ctx.font = `bold 13px ${SANS}`
    ctx.textAlign = 'left'
    ctx.textBaseline = 'top'
    ctx.fillText('DELTA (buy − sell)', x0 + 6, dy0 + 4)
  }

  // ---- footprint ladder --------------------------------------------------------------------------------------
  if (scene.ladder) {
    const lx = x1 + axisW + 14
    const lw = ladderW - 14
    roundRect(ctx, lx, y0 - 6, lw, y1 - y0 + 12 + (deltaH ? deltaH + 8 : 0), 8)
    ctx.fillStyle = PAL.panel
    ctx.fill()
    ctx.fillStyle = PAL.text
    ctx.font = `bold 14px ${SANS}`
    ctx.textAlign = 'left'
    ctx.textBaseline = 'top'
    ctx.fillText(scene.ladder.title, lx + 10, y0 + 2)
    ctx.fillStyle = PAL.dim
    ctx.font = `12px ${SANS}`
    ctx.fillText('SELL ◄ price ► BUY', lx + 10, y0 + 22)
    const rows = [...scene.ladder.rows].sort((a, b) => b.price - a.price)
    const top = y0 + 46
    const avail = y1 + (deltaH ? deltaH + 8 : 0) - top - 6
    const rh = Math.min(30, avail / Math.max(1, rows.length))
    const maxV = Math.max(1e-9, ...rows.map((r) => Math.max(r.buy, r.sell)))
    const midX = lx + 10 + (lw - 20) / 2
    const half = (lw - 20) / 2 - 62
    rows.forEach((r, i) => {
      const y = top + i * rh
      const sw = (r.sell / maxV) * half
      const bw = (r.buy / maxV) * half
      ctx.fillStyle = rgba(PAL.down, 0.75)
      ctx.fillRect(midX - 34 - sw, y + 2, sw, rh - 4)
      ctx.fillStyle = rgba(PAL.up, 0.75)
      ctx.fillRect(midX + 34, y + 2, bw, rh - 4)
      ctx.fillStyle = PAL.text
      ctx.font = `12px ${MONO}`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(fmtAxis(r.price, info.decimals), midX, y + rh / 2)
    })
    // the signal bar in numbers: total buy and sell volume and the delta
    const buyT = rows.reduce((s, r) => s + r.buy, 0)
    const sellT = rows.reduce((s, r) => s + r.sell, 0)
    const d = buyT - sellT
    const fmtV = (v: number): string => (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2))
    const sy = y1 + (deltaH ? deltaH + 8 : 0) - 54
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    ctx.font = `bold 14px ${MONO}`
    ctx.fillStyle = PAL.up
    ctx.fillText(`Buy   ${fmtV(buyT)}`, lx + 12, sy)
    ctx.fillStyle = PAL.down
    ctx.fillText(`Sell  ${fmtV(sellT)}`, lx + 12, sy + 20)
    ctx.fillStyle = d >= 0 ? PAL.up : PAL.down
    ctx.fillText(`Delta ${d >= 0 ? '+' : '−'}${fmtV(Math.abs(d))}`, lx + 12, sy + 40)
  }

  // ---- footer -----------------------------------------------------------------------------------------------
  ctx.fillStyle = PAL.dim
  ctx.font = `13px ${SANS}`
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.fillText(FOOTER[alert.kind], 20, H - footerH / 2 + 2)
}
