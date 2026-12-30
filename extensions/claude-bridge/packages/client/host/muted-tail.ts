import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import type { SentRecord } from '../session/sent-record.js'
import type { ChatHistoryStore } from './chat-history-store.js'
import { MAX_ENTRIES_PER_IPC } from './jsonl-entry-queue.js'

/** Remember where a shown chat paused, without keeping evicted rows alive.
 * Only an uninterrupted live append fits this shortcut. A changed status,
 * trim, duplicate, replay or subagent gap needs the normal snapshot. */
export function rememberTail(history: ChatHistoryStore): ((count: number) => boolean) | undefined {
  const { historyId, cachedJsonlStatus: status } = history
  const start = history.cachedJsonlEntries.length
  if (!start || !status?.replayComplete || history.replaying) return
  return count => {
    if (count > MAX_ENTRIES_PER_IPC || history.historyId !== historyId || history.replaying ||
        history.cachedJsonlStatus !== status || history.cachedJsonlEntries.length !== start + count) return false
    const rows = history.chatWindow.tail(count)
    if (rows.length !== count || rows.some((row, i) => row !== history.cachedJsonlEntries[start + i])) return false
    // Only ordinary new messages. Rebuilding the agent tree and recovering
    // a replayed tool call require replay boundaries.
    if (!rows.every(plainMessage)) return false
    history.host.replayHandoff()
    history.batcher.flushMain()
    history.batcher.flushSubagent()
    emitPageEvent(history.window.webContents, 'jsonl-entries', history.tabId, rows)
    return true
  }
}

function plainMessage(row: SentRecord): boolean {
  if (!row.uuid || row.isSidechain || row.agentId || row.subagentId || row.isMeta ||
      (row.type !== 'user' && row.type !== 'assistant')) return false
  const content = row.message?.content
  return typeof content === 'string' || (Array.isArray(content) && content.every(block => block?.type === 'text'))
}
