// The way of transcript rows into a tab: live and replayed ones, older pages,
// and an archived segment shown in place of the window.
import { isChatStoredEntry, minimumOrdinal, orderEntries } from '@kamin/bridge-client/transcript'
import type { JsonlEntryData } from '../types/jsonl'
import { dropRenderModelCache } from './render-models'
import { stripBridgeContext } from '../utils/bridge-context'
import { heldConversation } from './archived-view'
import { markMissed, newRuns } from './history-gaps'
import { trimHeavyToolResults } from './heavy-tool-result'
import { transcriptDrops } from './jsonl-diagnostics'
import { joinAnswers, mergeRows } from '@kamin/bridge-client/chat-view'
import { heldRows, replaceRows, seenRows, showRows } from './jsonl-store'
import { enforceTabCap } from './jsonl-window'
import { restInBackground } from './resting-tail'
import { scheduleQueueReconciliation } from './queue'
import { settleStalledStubs } from './stub-sweep'
import { setThinkingExpanded } from './thinking-display'

/** Rows of the current conversation. True when the tab shows something new. */
export function appendJsonlEntries(tabId: string, entries: JsonlEntryData[]): boolean {
  for (const entry of entries) {
    if (isThinkingDisplay(entry) && typeof entry.thinkingExpanded === 'boolean') {
      setThinkingExpanded(tabId, entry.thinkingExpanded)
    }
  }
  const rows = chatRows(entries)
  const held = heldConversation(tabId)
  if (!held) return merge(tabId, rows, false)
  held.append(rows)
  return false
}

const isThinkingDisplay = (entry: JsonlEntryData) => entry.subtype === 'engine_thinking_display'

/** The rows a chat keeps, with only the display prefix of tool output. */
function chatRows(entries: readonly JsonlEntryData[]): JsonlEntryData[] {
  const rows = entries.filter((entry) => !isThinkingDisplay(entry) && isChatStoredEntry(entry))
  for (const entry of rows) {
    stripBridgeContext(entry)
    trimHeavyToolResults(entry)
  }
  return rows
}

function merge(tabId: string, rows: readonly JsonlEntryData[], older: boolean): boolean {
  if (rows.length === 0) return false
  const runs = older ? [] : newRuns(heldRows(tabId), rows)
  const merged = mergeRows(heldRows(tabId), rows, {
    seen: seenRows(tabId),
    older,
    onRepeat: (reason, e) => transcriptDrops.record(tabId, reason, e),
  })
  if (!merged) return false
  markMissed(tabId, merged.rows, runs)
  showRows(tabId, merged.rows, merged.from, merged.prepended)
  enforceTabCap(tabId)
  restInBackground(tabId)
  settleStalledStubs(tabId)
  scheduleQueueReconciliation(tabId)
  return true
}

/** Replace the whole resident window with one archived compact segment loaded
 *  from the mirror (the "jump to an out-of-window conversation" path). Unlike
 *  prepend, this DROPS the live tail — the user asked to look at a different
 *  segment — so it resets the seen-sets to exactly these records. The mirror's
 *  stored `_ord` is from a different replay, so re-tag ascending for a stable
 *  order, and trim heavy tool bodies like the live ingest does. Returns the
 *  count stored. Pair with setArchivedView to gate live appends off. */
export function replaceWindowWithSegment(tabId: string, records: readonly JsonlEntryData[]): number {
  const kept = chatRows(records)
  kept.forEach((e, i) => { (e as { _ord?: number })._ord = i })
  const ordered = orderEntries(joinAnswers(orderEntries(kept)))
  dropRenderModelCache(tabId)
  replaceRows(tabId, ordered)
  return ordered.length
}

/** An older page of the window ON SCREEN (the scroll-up path), also of an
 *  archived one: it is never held back as a row of the current conversation
 *  (INC-2026-0104). A page can begin/end inside a split assistant message, so it
 *  goes through the same merge as live rows; raw concatenation would leave its
 *  prefix outside the canonical bubble. */
export function prependJsonlEntries(tabId: string, older: JsonlEntryData[]): boolean {
  const { uuids } = seenRows(tabId)
  // Dedup against the store's seen-set AND within the page itself: a page that
  // ever contained two lines with the same uuid (a duplicate write) must not
  // double the row — the outer `seen` check alone would pass both, as neither is
  // in `seen` at filter time.
  const inPage = new Set<string>()
  const fresh = older.filter((e) => {
    if (!e.uuid) return true
    if (uuids.has(e.uuid) || inPage.has(e.uuid)) return false
    inPage.add(e.uuid)
    return true
  })
  if (fresh.length === 0) return false

  // Rebase replay-local ordinals once, for legacy rows without persistent file
  // positions or timestamps.
  const minOrd = minimumOrdinal(heldRows(tabId))
  const base = (minOrd === Number.MAX_SAFE_INTEGER ? 0 : minOrd) - fresh.length
  fresh.forEach((e, i) => { (e as { _ord?: number })._ord = base + i })
  return merge(tabId, chatRows(fresh), true)
}
