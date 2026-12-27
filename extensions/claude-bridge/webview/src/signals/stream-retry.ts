// The API can recover before the advertised retry deadline. A deadline
// only expires a notice when no newer progress has reached this tab.
import { signal } from '@preact/signals'
import type { StreamingStatus } from '@kamin/bridge-contracts/mcp-protocol'
import { providerNetworkNotice } from '@kamin/bridge-client/chat-view'
import { removeTabValue } from './tab-value'

interface Retry {
  text: string
  cause?: ReturnType<typeof providerNetworkNotice>
}

export const streamRetry = signal(new Map<string, Retry>())

const RETRY_SHOWN_MS = 6000
const timers = new Map<string, ReturnType<typeof setTimeout>>()

export function clearStreamRetry(tabId: string): void {
  const timer = timers.get(tabId)
  if (timer !== undefined) clearTimeout(timer)
  timers.delete(tabId)
  removeTabValue(streamRetry, tabId)
}

export function noteStreamRetry(tabId: string, info: StreamingStatus): void {
  const old = timers.get(tabId)
  if (old !== undefined) clearTimeout(old)
  timers.delete(tabId)
  if ('reconnect' in info) {
    if (!info.reconnect) return clearStreamRetry(tabId)
    const { attempt, limit, warning } = info.reconnect
    const text = attempt && limit ? `Reconnecting… ${attempt}/${limit}` : 'Reconnecting…'
    const cause = warning ? providerNetworkNotice(warning) : null
    streamRetry.value = new Map(streamRetry.peek()).set(tabId, { text, cause })
    return
  }
  const secs = info.retryAfterMs ? Math.ceil(info.retryAfterMs / 1000) : null
  const text = `${info.code === 429 ? 'Rate limited' : `Provider busy (${info.code})`} · Retrying${secs ? ` in ~${secs}s` : ''}…`
  timers.set(tabId, setTimeout(() => clearStreamRetry(tabId), Math.max(RETRY_SHOWN_MS, info.retryAfterMs ?? 0)))
  streamRetry.value = new Map(streamRetry.peek()).set(tabId, { text })
}
