// Opening a compact segment, shared by the strip's click handler and the command
// API. Only the state transitions live here; the strip keeps its own UI bits
// (closing the overflow menu, scrolling the pill into view), which a scripted
// call has no business doing. Every transition has an outcome in
// signals/segment-nav: loaded, or failed with its reason and the same transition
// to retry, while the reader keeps the view they had.
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import type { DisplaySegment } from '../signals/compact-segments'
import { activeSegmentTsByTab, setActiveSegment } from '../signals/compact-segments'
import { setArchivedView, archivedViewTs, archivedRange } from '../signals/jsonl'
import { activeTabId } from '../signals/tabs'
import { beginSegmentNav, failSegmentNav, segmentNavByTab, settleSegmentNav } from '../signals/segment-nav'

/** How long an archived segment's page may take before the load is given up. */
export const SEGMENT_LOAD_TIMEOUT_MS = 20_000

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** Back to the view that was shown before a failed load: the live window, or the
 *  archived segment still held on screen (its page was never replaced). */
function restoreView(tabId: string, previous: ReturnType<typeof archivedRange>): void {
  setArchivedView(tabId, previous?.fromTs ?? null, previous?.toTs)
}

function askCurrent(bridge: KaminBridgeApi, tabId: string): void {
  try {
    bridge.requestJsonlReplay(tabId)
    settleSegmentNav(tabId)
  } catch (error) {
    // The live window is back on screen; only its refresh failed.
    failSegmentNav(tabId, { kind: 'current' }, `Current conversation was not refreshed: ${reasonOf(error)}`)
  }
}

function loadArchived(bridge: KaminBridgeApi, tabId: string, seg: DisplaySegment, total: number, previous: ReturnType<typeof archivedRange>): void {
  const target = { kind: 'segment' as const, seg, total }
  setArchivedView(tabId, seg.fromTs, seg.toTs)
  beginSegmentNav(tabId, target, SEGMENT_LOAD_TIMEOUT_MS, () => {
    if (archivedViewTs(tabId) === seg.fromTs) restoreView(tabId, previous)
    failSegmentNav(tabId, target, 'This conversation did not load in time.')
  }, previous)
  try {
    bridge.loadSegment(tabId, seg.fromTs, seg.toTs)
  } catch (error) {
    restoreView(tabId, previous)
    failSegmentNav(tabId, target, `This conversation could not be loaded: ${reasonOf(error)}`)
  }
}

function openCurrent(bridge: KaminBridgeApi, tabId: string): void {
  settleSegmentNav(tabId)
  if (archivedRange(tabId) === undefined) return
  setArchivedView(tabId, null)
  askCurrent(bridge, tabId)
}

/** The end of the shown chat, whatever part of it is being read: the person sent
 *  a message from here and waits for it and its answer. */
export function showChatEnd(bridge: KaminBridgeApi): void {
  const id = activeTabId.peek()
  if (!id) return
  openCurrent(bridge, id)
  if (activeSegmentTsByTab.peek().has(id)) setActiveSegment(-1)
  window.__scrollChatToBottom?.()
}

/** Show `seg`. Resident (in-window) → just move the index. Out-of-window → load
 *  it from the mirror as an archived view. Latest → back to the live Current
 *  view, reloading if we were parked in an archived one. */
export function openDisplaySegment(
  bridge: KaminBridgeApi, seg: DisplaySegment, totalSegments: number,
): void {
  const id = activeTabId.value
  if (!id) return
  const pending = segmentNavByTab.peek().get(id)
  const wasArchived = archivedRange(id) !== undefined
  const previous = pending?.status === 'loading' ? pending.previous : archivedRange(id)
  if (seg.isLatest) {
    openCurrent(bridge, id)
    setActiveSegment(seg.residentIdx >= 0 ? seg.residentIdx : totalSegments - 1)
    return
  }
  if (seg.resident && seg.residentIdx >= 0 && !wasArchived) {
    settleSegmentNav(id)
    setActiveSegment(seg.residentIdx) // in-window: no load needed
    return
  }
  // Out-of-window (or switching between archived views): load it whole by ts
  // range. The gate holds live entries off; onSegmentPage replaces the window.
  loadArchived(bridge, id, seg, totalSegments, previous)
}

/** Run the tab's failed transition again. */
export function retrySegmentNav(bridge: KaminBridgeApi, tabId: string): void {
  const nav = segmentNavByTab.peek().get(tabId)
  if (!nav || nav.status !== 'failed') return
  if (nav.target.kind === 'current') askCurrent(bridge, tabId)
  else loadArchived(bridge, tabId, nav.target.seg, nav.target.total, archivedRange(tabId))
}
