// Big trades on candle close: the chart's Big Trades indicator (cumulative mode, src/overlays/takerOrders.ts) run on
// the recorder's tape, posted as one text message per candle that had at least one big trade. A big trade belongs
// to the candle its first print fell in, as on the chart. Pure: the bot feeds it tape prints and the clock.

import { ClusterBuilder, type TapePrint, type TradeCluster } from '../overlays/takerOrders.ts'
import { emptyScene } from './detect.ts'
import { esc, fmtPrice, fmtTime } from './format.ts'
import { SYMBOL_INFO, TF_SECONDS, type Alert, type BotSymbol } from './types.ts'

/** Wait this long after a candle's close before reporting it (the recorder writes its tape every second). */
export const SETTLE_MS = 3000

/**
 * Cumulative big-trade clusters from tape prints pushed in time order. Keeps only clusters of at least `minVolume`
 * (base units: oz for gold) and knows when the cluster still being built started, so a candle is only reported
 * once nothing that began inside it can still grow.
 */
export class BigTradeTape {
  readonly minVolume: number
  private readonly builder = new ClusterBuilder('cumulative')
  /** Print times (µs) since the last finished cluster: the still-open cluster starts at the first of them. */
  private open: number[] = []
  /** Finished big clusters not yet taken. */
  private done: TradeCluster[] = []
  /** Newest print time pushed, ms. */
  lastPrintMs = 0

  constructor(minVolume: number) {
    this.minVolume = minVolume
  }

  push(p: TapePrint): void {
    this.lastPrintMs = Math.floor(p.tUs / 1000)
    this.open.push(p.tUs)
    this.finish(this.builder.push(p, this.lastPrintMs))
  }

  /** Close the open cluster once the tape has been quiet long enough (the chart's live rule), as of `nowMs`. */
  flush(nowMs: number): void {
    const out = this.builder.flush(nowMs)
    if (out.length) {
      this.open = []
      this.finish(out, true)
    }
  }

  /** Start (ms) of the cluster still being built, or null if none is open. */
  get openSince(): number | null {
    return this.open.length ? Math.floor(this.open[0] / 1000) : null
  }

  /** Finished big clusters, oldest first. */
  get clusters(): readonly TradeCluster[] {
    return this.done
  }

  /** Forget finished clusters that started before `beforeMs` (every timeframe has reported them). */
  prune(beforeMs: number): void {
    this.done = this.done.filter((c) => c.time >= beforeMs)
  }

  private finish(clusters: TradeCluster[], all = false): void {
    if (!clusters.length) return
    if (!all) {
      const last = Math.max(...clusters.map((c) => c.lastTime))
      this.open = this.open.filter((us) => Math.floor(us / 1000) > last)
    }
    for (const c of clusters) if (c.qty >= this.minVolume) this.done.push(c)
  }
}

/** Close time (ms) of the newest candle of `tf` that can be reported at `nowMs` with the tape as it is. */
export function readyClose(tf: string, nowMs: number, openSince: number | null): number {
  const tfMs = TF_SECONDS[tf] * 1000
  let close = Math.floor((nowMs - SETTLE_MS) / tfMs) * tfMs
  // a cluster still being built belongs to the candle it started in: wait for it
  if (openSince !== null && openSince < close) close = Math.floor(openSince / tfMs) * tfMs
  return close
}

const qtyText = (q: number): string => q.toLocaleString('en-US', { maximumFractionDigits: q >= 100 ? 1 : 2 })

/** One alert per candle (open time > `sinceOpen`, close ≤ `upToClose`) with big trades in it. */
export function bigTradeAlerts(symbol: BotSymbol, tf: string, clusters: readonly TradeCluster[], minVolume: number, sinceOpen: number, upToClose: number): Alert[] {
  const tfMs = TF_SECONDS[tf] * 1000
  const byCandle = new Map<number, TradeCluster[]>()
  for (const c of clusters) {
    const open = Math.floor(c.time / tfMs) * tfMs
    if (open <= sinceOpen || open + tfMs > upToClose) continue
    byCandle.set(open, [...(byCandle.get(open) ?? []), c])
  }
  const name = SYMBOL_INFO[symbol].name
  const unit = symbol === 'XAUTUSD' ? ' oz' : ''
  const out: Alert[] = []
  for (const [open, list] of [...byCandle].sort((a, b) => a[0] - b[0])) {
    list.sort((a, b) => a.time - b.time)
    const buy = list.filter((c) => c.side === 'buy').reduce((s, c) => s + c.qty, 0)
    const sell = list.filter((c) => c.side === 'sell').reduce((s, c) => s + c.qty, 0)
    const side: 1 | -1 | 0 = buy > sell ? 1 : sell > buy ? -1 : 0
    const text = [
      `🐋 <b>BIG TRADES · ${esc(name)}</b> · ${esc(tf)} candle closed ${fmtTime(open + tfMs)}`,
      '',
      ...list.map((c) => `${c.side === 'buy' ? '🟢 BUY' : '🔴 SELL'} <b>${qtyText(c.qty)}${unit}</b> @ <code>${fmtPrice(symbol, c.price)}</code>`),
      '',
      `Buyers ${qtyText(buy)}${unit} · Sellers ${qtyText(sell)}${unit} · min ${qtyText(minVolume)}${unit}, cumulative`,
    ].join('\n')
    out.push({
      key: `bigtrades|${symbol}|${tf}|${open}`,
      kind: 'bigtrades',
      symbol,
      tf,
      time: open,
      side,
      headline: `BIG TRADES · ${tf}`,
      caption: text,
      simple: text,
      scene: emptyScene([], tf),
      textOnly: true,
    })
  }
  return out
}
