// The transcript of every open chat: the entry point for the rest of the page.
import { dropRenderModelCache } from '../components/jsonl-viewer/derived-cache'
import { closeArchive, openArchive } from './archived-view'
import { transcriptDrops } from './jsonl-diagnostics'
import { appendJsonlEntries, replaceWindowWithSegment } from './jsonl-ingest'
import { clearTaskProjection } from './jsonl-project'
import { dropRows, jsonlEntriesByTab } from './jsonl-store'
import { dropGrownStubs, forgetStreaming, showStream } from './jsonl-streaming'
import { forgetStructure } from './jsonl-structure'
import { forgetWindow, oweRefill, startGeneration } from './jsonl-window'
import { clearMessageText } from './message-display'
import { setReplayProgress } from './replay-progress'
import { forgetResting } from './resting-tail'
import { forgetStubs } from './stub-sweep'
import { completedReplays } from './tab-load'
import { clearThinkingExpanded } from './thinking-display'
import type { JsonlEntryData } from '../types/jsonl'

export { archivedRange, archivedViewTs } from './archived-view'
export { collectSessionDiag } from './jsonl-diagnostics'
export { appendJsonlEntries, prependJsonlEntries, replaceWindowWithSegment } from './jsonl-ingest'
export { jsonlEntriesByTab, jsonlSeenUuidsByTab } from './jsonl-store'
export { abortStreamingForTab, applyStreamingDelta, applyStreamingEntry } from './jsonl-streaming'
export { getJsonlStructureVersion } from './jsonl-structure'
export {
  clearRefillDebt, getJsonlGeneration, SCROLL_UP_MAX, STORE_SLACK, STORE_WINDOW, tabNeedsRefill, tabOwesHistory,
  trimTabToWindow,
} from './jsonl-window'

export function getJsonlEntries(tabId: string): JsonlEntryData[] {
  return jsonlEntriesByTab.value.get(tabId) ?? []
}

/** Shows the chat from `ts` to `toTs`; null comes back to the current
 *  conversation, with everything it got meanwhile. */
export function setArchivedView(tabId: string, ts: string | null, toTs = ''): void {
  if (ts !== null) return openArchive(tabId, { fromTs: ts, toTs })
  const held = closeArchive(tabId)
  if (!held) return
  replaceWindowWithSegment(tabId, held.window)
  appendJsonlEntries(tabId, held.arrivedRows())
  for (const [id, entry] of held.streams) showStream(tabId, entry, id)
}

/** Wipes a tab's transcript for a new one; the tab then owes a refill. */
export function clearJsonlEntries(tabId: string): void {
  clearMessageText(tabId)
  transcriptDrops.clear(tabId)
  clearTaskProjection(tabId)
  completedReplays.delete(tabId)
  clearThinkingExpanded(tabId)
  dropGrownStubs(tabId)
  startGeneration(tabId)
  closeArchive(tabId)
  oweRefill(tabId)
  dropRenderModelCache(tabId)
  dropRows(tabId)
  setReplayProgress(tabId, null) // a cleared/compacted tab's old bar is meaningless
}

/** The tab closed: everything held for it goes, including what a wipe keeps
 *  for the tab's next transcript (its paging generation and refill mark). */
export function forgetJsonlTab(tabId: string): void {
  clearJsonlEntries(tabId)
  forgetStubs(tabId)
  forgetStreaming(tabId)
  forgetStructure(tabId)
  forgetWindow(tabId)
  forgetResting(tabId)
}
