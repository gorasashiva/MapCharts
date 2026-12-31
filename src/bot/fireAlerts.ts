// Fire colour-change alerts: the chart's Fire indicator (examples/basic/jkFireDeadline.ts, default inputs) computed
// on a higher timeframe (Calculation → Timeframe, "Wait for timeframe closes" on) over a lower-timeframe chart, as in
// the Fire settings dialog. An alert is posted whenever the histogram changes colour — grey (rising) ↔ red
// (falling) — whether the bars are above or below zero. Pure: the bot feeds it closed candles and the clock.

import type { Candle } from '../core/types.ts'
import { FIRE_DEFAULTS, fireOnChart } from '../overlays/jkFireDeadlineModel.ts'
import { emptyScene } from './detect.ts'
import { esc, fmtPrice, fmtTime } from './format.ts'
import { SYMBOL_INFO, TF_SECONDS, type Alert, type BotSymbol } from './types.ts'

const fmtOsc = (v: number): string => (Math.abs(v) >= 1 ? v.toFixed(2) : Math.abs(v) >= 0.01 ? v.toFixed(4) : v.toFixed(5))

/**
 * One alert per chart bar (open time > `sinceOpen`) where the Fire colour, calculated on `calcTf`, changed.
 * `candles` must be closed `chartTf` candles; with waiting on, a change can only land on a bar that closes a `calcTf` candle.
 */
export function fireColorAlerts(symbol: BotSymbol, chartTf: string, calcTf: string, candles: Candle[], sinceOpen: number, now: number, waitClose = true): Alert[] {
  const calcMin = TF_SECONDS[calcTf] / 60
  const r = fireOnChart(candles, FIRE_DEFAULTS, calcTf === chartTf ? 0 : calcMin, waitClose, now)
  const name = SYMBOL_INFO[symbol].name
  const chartMs = TF_SECONDS[chartTf] * 1000
  const out: Alert[] = []
  for (let i = 1; i < candles.length; i++) {
    const v = r.osc[i]
    const p = r.osc[i - 1]
    if (v === null || p === null || r.rising[i] === r.rising[i - 1]) continue
    const bar = candles[i]
    if (bar.time <= sinceOpen) continue
    const rising = r.rising[i]
    const where = v > 0 ? 'above zero' : v < 0 ? 'below zero' : 'at zero'
    const colour = rising ? '⚪ <b>GREY</b> (Fire rising)' : '🔴 <b>RED</b> (Fire falling)'
    const plain = rising ? '⚪ GREY (rising)' : '🔴 RED (falling)'
    const text = [
      `🔥 <b>FIRE COLOUR CHANGE · ${esc(name)}</b> · ${esc(calcTf)} Fire on ${esc(chartTf)} chart`,
      '',
      `Turned ${colour}`,
      `Fire <code>${fmtOsc(v)}</code> (${where}) · price <code>${fmtPrice(symbol, bar.close)}</code>`,
      `${esc(chartTf)} candle closed ${fmtTime(bar.time + chartMs)}`,
    ].join('\n')
    out.push({
      key: `fire|${symbol}|${chartTf}|${calcTf}|${bar.time}`,
      kind: 'fire',
      symbol,
      tf: chartTf,
      time: bar.time,
      side: rising ? 1 : -1,
      headline: `FIRE ${plain} · ${calcTf}`,
      caption: text,
      simple: text,
      scene: emptyScene([], chartTf),
      textOnly: true,
    })
  }
  return out
}
