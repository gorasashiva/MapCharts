// The GEX tab is the GEX app in gexindia/: dealer gamma exposure for every coin Delta Exchange India lists options on —
// dashboard, GEX graph / chain / compare / timeline, chart, calculator, integrations and replay.
// It is its own React build served at /gexindia/ with a FastAPI backend behind /gexindia/api/, so it shares
// no code, CSS or state with the chart indicators and overlays (gex.ts, gexV2.ts, ... stay as they are).
//
// The page is loaded when the tab opens and dropped when it closes, so a hidden tab never polls the backend.

import { el } from './ui'

const APP_URL = 'gexindia/' // relative to the page, like the other served paths

export class GexDashboardView {
  readonly el: HTMLElement
  private frame: HTMLIFrameElement | null = null

  constructor(container: HTMLElement) {
    this.el = container
  }

  async activate(): Promise<void> {
    if (this.frame) return
    this.frame = el('iframe', { src: APP_URL, title: 'GEX · Delta options', allow: 'clipboard-write; fullscreen' })
    this.el.append(this.frame)
  }

  deactivate(): void {
    this.frame?.remove()
    this.frame = null
  }
}
