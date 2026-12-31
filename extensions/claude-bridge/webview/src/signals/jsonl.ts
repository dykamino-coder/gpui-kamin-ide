// The transcript of every open chat: the entry point for the rest of the page.
import { batch } from '@preact/signals'
import { isStub } from '@kamin/bridge-client/chat-view'
import { heldBefore } from '@kamin/bridge-client/transcript'
import type { JsonlEntryData } from '../types/jsonl'
import { dropRenderModelCache } from './render-models'
import { closeArchive, heldConversation, openArchive } from './archived-view'
import { continuesAfter, forgetHistory, historyOf, nameHistory, renewGaps } from './history-gaps'
import { transcriptDrops } from './jsonl-diagnostics'
import { appendJsonlEntries, replaceWindowWithSegment } from './jsonl-ingest'
import { clearTaskProjection } from './jsonl-project'
import { dropRows, forgetShownRows, heldRows, replaceRows } from './jsonl-store'
import { dropGrownStubs, forgetStreaming, showStream } from './jsonl-streaming'
import { forgetStructure } from './jsonl-structure'
import { clearRefillDebt, forgetWindow, oweRefill, startGeneration } from './jsonl-window'
import { clearMessageText } from './message-display'
import { setReplayProgress } from './replay-progress'
import { forgetResting } from './resting-tail'
import { forgetStubs } from './stub-sweep'
import { completedReplays, earlierPrompts, openingTab, setUsageStart } from './tab-load'
import { clearThinkingExpanded } from './thinking-display'
import { forgetReplacement, startReplacement } from './transcript-replacement'

export { archivedRange, archivedViewTs } from './archived-view'
export { collectSessionDiag } from './jsonl-diagnostics'
export { appendJsonlEntries, prependJsonlEntries, replaceWindowWithSegment } from './jsonl-ingest'
export { getJsonlEntries, jsonlEntriesByTab, jsonlSeenUuidsByTab } from './jsonl-store'
export { abortStreamingForTab, applyStreamingDelta, applyStreamingEntry } from './jsonl-streaming'
export { getJsonlStructureVersion } from './jsonl-structure'
export {
  clearRefillDebt, getJsonlGeneration, SCROLL_UP_MAX, STORE_SLACK, STORE_WINDOW, tabNeedsRefill, tabOwesHistory,
  trimTabToWindow,
} from './jsonl-window'

/** Shows the chat from `ts` to `toTs`; null comes back to the current
 *  conversation, with everything it got meanwhile. */
export function setArchivedView(tabId: string, ts: string | null, toTs = ''): void {
  if (ts !== null) return openArchive(tabId, { fromTs: ts, toTs })
  const held = closeArchive(tabId)
  if (!held) return
  replaceWindowWithSegment(tabId, held.window)
  appendJsonlEntries(tabId, held.arrivedRows())
  for (const entry of held.streams.values()) showStream(tabId, entry)
}

/** Wipes a tab's transcript for a new one; the tab then owes a refill. `anew`:
 *  the conversation starts from nothing, so no history of it is waited for. */
export function clearJsonlEntries(tabId: string, anew = false): void {
  forgetReplacement(tabId)
  forgetHistory(tabId)
  clearMessageText(tabId)
  transcriptDrops.clear(tabId)
  clearTaskProjection(tabId)
  openingTab(tabId, false)
  setUsageStart(tabId)
  earlierPrompts.delete(tabId)
  if (anew) completedReplays.add(tabId)
  else completedReplays.delete(tabId)
  clearThinkingExpanded(tabId)
  dropGrownStubs(tabId)
  startGeneration(tabId)
  closeArchive(tabId)
  oweRefill(tabId)
  dropRenderModelCache(tabId)
  dropRows(tabId)
  setReplayProgress(tabId, null) // a cleared/compacted tab's old bar is meaningless
}

/** Another transcript follows in place of the held one: `show` gets its rows, in
 *  one step with the end of the old ones. A tab without rows has nothing to keep.
 *  `again`: it is the same conversation, whose answer may go on streaming. The
 *  host sends its end; the older rows the reader had asked for stay above it. */
export function replaceTranscript(tabId: string, show: (rows: JsonlEntryData[]) => void, again = false): void {
  const old = heldRows(tabId)
  if (!old.length) {
    clearJsonlEntries(tabId)
    return show([])
  }
  const answering = new Set(old.flatMap((row) => (isStub(row) ? [row.message?.id] : [])))
  const from = Date.now()
  oweRefill(tabId)
  startReplacement(tabId, (rows, ended, id) =>
    batch(() => {
      // An answer that began meanwhile belongs to the new transcript, and in the
      // same conversation one that was written meanwhile.
      const begun = heldRows(tabId).filter((row) => isStub(row) &&
        (!answering.has(row.message?.id) || (again && (row.__streamStartedAt ?? 0) >= from)))
      const previous = historyOf(tabId)
      const same = again && (!id || !previous || id === previous)
      const held = heldRows(tabId)
      const archive = heldConversation(tabId)
      const confirmed = same && id && id === previous
      renewGaps(tabId)
      if (confirmed && archive) {
        // The snapshot belongs behind the archive, just like live arrivals.
        continuesAfter(tabId, [...archive.window, ...archive.arrivedRows()], rows)
        show(rows)
        if (ended) clearRefillDebt(tabId)
        return
      }
      const separated = confirmed && continuesAfter(tabId, held, rows)
      const older = separated ? held : same && !archive ? heldBefore(held, rows) : []
      if (older.length) keepOlder(tabId, older, ended)
      else clearJsonlEntries(tabId, ended)
      if (id) nameHistory(tabId, id)
      show(rows)
      for (const answer of begun) showStream(tabId, answer)
      if (ended) clearRefillDebt(tabId)
    }),
  )
}

/** The same history goes on: its paging, its place and what was opened in it stay. */
function keepOlder(tabId: string, older: readonly JsonlEntryData[], ended: boolean): void {
  if (ended) completedReplays.add(tabId)
  setReplayProgress(tabId, null)
  // Keep the verified order, dedup and render indices for a pure append.
  if (older === heldRows(tabId) && !older.some(isStub)) return
  dropGrownStubs(tabId)
  dropRenderModelCache(tabId)
  replaceRows(tabId, older.filter(row => !isStub(row)))
}

/** The tab closed: everything held for it goes, including what a wipe keeps
 *  for the tab's next transcript (its paging generation and refill mark). */
export function forgetJsonlTab(tabId: string): void {
  clearJsonlEntries(tabId)
  forgetStubs(tabId)
  forgetStreaming(tabId)
  forgetStructure(tabId)
  forgetShownRows(tabId)
  forgetWindow(tabId)
  forgetResting(tabId)
}
