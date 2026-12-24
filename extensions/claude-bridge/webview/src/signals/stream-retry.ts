// The API can recover before the advertised retry deadline. A deadline
// only expires a notice when no newer progress has reached this tab.
import { signal } from '@preact/signals'
import { removeTabValue } from './tab-value'

export const streamRetry = signal(new Map<string, string>())

const RETRY_SHOWN_MS = 6000
const timers = new Map<string, ReturnType<typeof setTimeout>>()

export function clearStreamRetry(tabId: string): void {
  const timer = timers.get(tabId)
  if (timer === undefined) return
  clearTimeout(timer)
  timers.delete(tabId)
  removeTabValue(streamRetry, tabId)
}

export function noteStreamRetry(tabId: string, info: { code: number; retryAfterMs?: number }): void {
  const secs = info.retryAfterMs ? Math.ceil(info.retryAfterMs / 1000) : null
  const text = `${info.code === 429 ? 'Rate limited' : `Anthropic busy (${info.code})`}: Claude is retrying${secs ? ` in ~${secs}s` : ''}…`
  const old = timers.get(tabId)
  if (old !== undefined) clearTimeout(old)
  timers.set(tabId, setTimeout(() => clearStreamRetry(tabId), Math.max(RETRY_SHOWN_MS, info.retryAfterMs ?? 0)))
  streamRetry.value = new Map(streamRetry.peek()).set(tabId, text)
}
