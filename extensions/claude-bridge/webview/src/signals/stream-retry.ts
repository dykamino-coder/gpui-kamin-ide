// Claude's API answered "rate limited" or "busy" and the CLI retries on its own.
// The activity strip above the input shows it for the retry's wait, in place of
// the working text: a status, so not a toast (owner's rule, 18.12).
import { signal } from '@preact/signals'

export const streamRetry = signal(new Map<string, string>())

const RETRY_SHOWN_MS = 6000

export function noteStreamRetry(tabId: string, info: { code: number; retryAfterMs?: number }): void {
  const secs = info.retryAfterMs ? Math.ceil(info.retryAfterMs / 1000) : null
  const text = `${info.code === 429 ? 'Rate limited' : `Anthropic busy (${info.code})`}: Claude is retrying${secs ? ` in ~${secs}s` : ''}…`
  streamRetry.value = new Map(streamRetry.value).set(tabId, text)
  setTimeout(() => {
    if (streamRetry.value.get(tabId) !== text) return
    const next = new Map(streamRetry.value)
    next.delete(tabId)
    streamRetry.value = next
  }, Math.max(RETRY_SHOWN_MS, info.retryAfterMs ?? 0))
}
