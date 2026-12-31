import { pageEventFrame } from '@kamin/bridge-contracts/page-events'
import type { PageTabs } from './page-host'

/** Only the standalone Console has no chat store. Give it one bounded local
 * tail while the terminal starts, never a transcript subscription or a wake. */
export function consoleTail(tabs: PageTabs, id: unknown, send: (frame: ReturnType<typeof pageEventFrame<'jsonl-entries'>>) => void): void {
  if (typeof id !== 'string' || tabs.activeSwitch().tabId !== id) return
  const tab = tabs.getConnection(id)
  if (!tab) return
  const deliver = (rows: ReturnType<typeof tab.getChatEntries>) => {
    if (rows.length && tabs.activeSwitch().tabId === id && tabs.getConnection(id) === tab)
      send(pageEventFrame('jsonl-entries', id, rows))
  }
  const rows = tab.getChatEntries(80)
  if (rows.length) return deliver(rows)
  void tab.replayFromMirror(80, (channel, _, entries) => {
    if (channel === 'jsonl-entries' && Array.isArray(entries)) deliver(entries)
  }).then((given) => {
    // The rows of the server came first: they are held here, and the local copy is not read.
    if (!given) deliver(tab.getChatEntries(80))
  }).catch(() => { /* An unavailable local mirror does not prevent opening the console. */ })
}
