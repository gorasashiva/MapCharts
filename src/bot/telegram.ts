// Minimal Telegram Bot API client for the signal bot: send a photo with an HTML caption, or a plain message.
// The token is only ever placed in the request URL and is scrubbed from every error text; nothing here logs it.

export interface TelegramCreds {
  token: string
  chatId: string
}

export interface SendResult {
  ok: boolean
  status: number
  /** Telegram's own explanation on failure (token removed). */
  description?: string
  messageId?: number
}

export interface SendOptions {
  /** Reply to an earlier message in the same chat, keeping position updates together. */
  replyToMessageId?: number
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>
type SleepLike = (ms: number) => Promise<void>

const defaultSleep: SleepLike = (ms) => new Promise((r) => setTimeout(r, ms))
const API = 'https://api.telegram.org'

/** Remove the bot token from a string before it is shown or logged. */
export function redact(text: string, token: string): string {
  return token ? text.split(token).join('<token>') : text
}

async function call(creds: TelegramCreds, method: string, body: FormData | string, headers: Record<string, string>, fetchImpl: FetchLike, sleep: SleepLike): Promise<SendResult> {
  const url = `${API}/bot${creds.token}/${method}`
  for (let attempt = 0; ; attempt++) {
    let res: Response
    try {
      res = await fetchImpl(url, { method: 'POST', body, headers })
    } catch (err) {
      return { ok: false, status: 0, description: redact(String((err as Error)?.message ?? err), creds.token) }
    }
    let json: { ok?: boolean; description?: string; result?: { message_id?: number }; parameters?: { retry_after?: number } } = {}
    try {
      json = await res.json()
    } catch {
      /* non-JSON answer: treated as a failure below */
    }
    if (res.status === 429 && attempt < 3) {
      // Telegram asks to wait: honour it, then retry the same message
      await sleep(((json.parameters?.retry_after ?? 5) + 1) * 1000)
      continue
    }
    if (res.ok && json.ok) return { ok: true, status: res.status, messageId: json.result?.message_id }
    return { ok: false, status: res.status, description: redact(json.description ?? `HTTP ${res.status}`, creds.token) }
  }
}

/** Send a PNG with an HTML caption (max 1024 chars). */
export function sendPhoto(creds: TelegramCreds, png: Uint8Array, caption: string, fetchImpl: FetchLike = fetch, sleep: SleepLike = defaultSleep, options: SendOptions = {}): Promise<SendResult> {
  const form = new FormData()
  form.set('chat_id', creds.chatId)
  form.set('caption', caption)
  form.set('parse_mode', 'HTML')
  if (options.replyToMessageId !== undefined) form.set('reply_parameters', JSON.stringify({ message_id: options.replyToMessageId }))
  form.set('photo', new Blob([png as BlobPart], { type: 'image/png' }), 'signal.png')
  return call(creds, 'sendPhoto', form, {}, fetchImpl, sleep)
}

/** Send a plain HTML message (status lines). */
export function sendMessage(creds: TelegramCreds, text: string, fetchImpl: FetchLike = fetch, sleep: SleepLike = defaultSleep, options: SendOptions = {}): Promise<SendResult> {
  const body = JSON.stringify({ chat_id: creds.chatId, text, parse_mode: 'HTML', disable_web_page_preview: true, ...(options.replyToMessageId !== undefined ? { reply_parameters: { message_id: options.replyToMessageId } } : {}) })
  return call(creds, 'sendMessage', body, { 'content-type': 'application/json' }, fetchImpl, sleep)
}
