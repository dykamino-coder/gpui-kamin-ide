import { pauseStreamingForTab } from '../../signals/jsonl-streaming'
import { clearStreamRetry, noteStreamRetry } from '../../signals/stream-retry'
import { showMessageText } from '../../signals/message-display'
import { applyStreamingEntry, applyStreamingDelta } from '../../signals/jsonl'
import { isClosedTab } from '../../signals/tab-connection-reconcile'
import type { ListenerPage } from './page'

export function listenToStreaming({ bridge, role }: ListenerPage): () => void {
  // Live streaming only feeds the chat viewer's in-flight bubble — it writes
  // into the jsonl store via applyStreaming*. The tools/customize panels don't
  // render it and plan/todos read only finalized TaskCreate/TodoWrite, so gate
  // it to chat and keep their stores from filling with streaming deltas.
  const streamingOn = role === 'chat'

  const unsubDisplay = streamingOn ? bridge.onMessageDisplay?.((tabId, id, text) => {
    if (!isClosedTab(tabId)) showMessageText(tabId, id, text)
  }) : undefined

  // MITM proxy live streaming entry — replace-by-message-id, no batching.
  const unsubStreamingEntry = streamingOn ? bridge.onStreamingEntry?.((tabId, entry) => {
    if (isClosedTab(tabId)) return
    if (!entry.isSidechain && entry.__streaming) clearStreamRetry(tabId)
    applyStreamingEntry(tabId, entry)
  }) : undefined

  // Incremental text/thinking append between boundary snapshots (protocol>=1).
  const unsubStreamingDelta = streamingOn ? bridge.onStreamingDelta?.((tabId, d) => {
    if (isClosedTab(tabId)) return
    if (d.appendText) clearStreamRetry(tabId)
    applyStreamingDelta(tabId, d)
  }) : undefined

  // Rate-limit / overload from the proxy — the CLI retries silently, so the
  // live row shows the wait until the engine resumes.
  const unsubStreamingStatus = streamingOn ? bridge.onStreamingStatus?.((tabId: string, info) => {
    if (isClosedTab(tabId)) return
    if ('reconnect' in info && info.reconnect) pauseStreamingForTab(tabId)
    noteStreamRetry(tabId, info)
  }) : undefined

  return () => {
    unsubDisplay?.()
    unsubStreamingEntry?.()
    unsubStreamingDelta?.()
    unsubStreamingStatus?.()
  }
}
