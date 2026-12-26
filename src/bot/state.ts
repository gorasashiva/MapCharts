// What the bot has already handled, so a restart or a slow poll never repeats or skips an alert.
// Pure functions over a plain object; the runner loads and saves it as JSON.

export interface BotState {
  v: 1
  /** alert key -> time (ms) it was sent. */
  sent: Record<string, number>
  /** watcher key -> bar time (ms) up to which signals were already handled. */
  since: Record<string, number>
  /** Telegram message id for each sent alert, used to reply to position updates. */
  messageIds: Record<string, number>
}

export const emptyState = (): BotState => ({ v: 1, sent: {}, since: {}, messageIds: {} })

/** Parse saved JSON; anything unreadable or the wrong shape starts a fresh state instead of crashing. */
export function parseState(text: string | null | undefined): BotState {
  if (!text) return emptyState()
  try {
    const j = JSON.parse(text) as Partial<BotState>
    if (j && j.v === 1 && j.sent && typeof j.sent === 'object' && j.since && typeof j.since === 'object') return { v: 1, sent: { ...j.sent }, since: { ...j.since }, messageIds: j.messageIds && typeof j.messageIds === 'object' ? { ...j.messageIds } : {} }
  } catch {
    /* corrupt file: start fresh */
  }
  return emptyState()
}

export const getMessageId = (s: BotState, key: string): number | undefined => s.messageIds[key]
export const setMessageId = (s: BotState, key: string, messageId: number): void => {
  s.messageIds[key] = messageId
}

export const hasSent = (s: BotState, key: string): boolean => key in s.sent
export const markSent = (s: BotState, key: string, now: number): void => {
  s.sent[key] = now
}

/** Bar time already handled for a watcher, or undefined the first time it is seen (the baseline run). */
export const getSince = (s: BotState, watcher: string): number | undefined => s.since[watcher]
export const setSince = (s: BotState, watcher: string, barTime: number): void => {
  s.since[watcher] = Math.max(barTime, s.since[watcher] ?? 0)
}

/** Drop sent-alert records older than `keepMs` so the file stays small. */
export function prune(s: BotState, now: number, keepMs = 14 * 24 * 3600 * 1000): void {
  for (const k of Object.keys(s.sent)) if (now - s.sent[k] > keepMs) delete s.sent[k]
}
