// How much of a transcript a tab keeps resident, and which tabs owe a refill.
import { signal } from '@preact/signals'
import { tabScrollMemory } from './scroll-memory'
import { keepReadingPlace, trimGaps } from './history-gaps'
import { heldRows, getJsonlEntries, replaceRows } from './jsonl-store'
import { activeTabId } from './tabs'
import { awaitsReplacement } from './transcript-replacement'

// ── Store memory cap (the OOM backstop) ──────────────────────────────────
// The resident-store bounds. Canonical home is here, in the signal layer that
// OWNS the store — the JsonlViewer imports them. A single WebView2 renderer
// hosts every role's iframe AND every tab's store; a marathon transcript held
// whole is what drove it past its ~4GB heap ceiling (OUT_OF_MEMORY).
//
// STORE_WINDOW  — entries the active tab keeps resident; older pages come back
//                 from the disk mirror on scroll-up.
// STORE_SLACK   — trim hysteresis, so a live dialog trims once every SLACK turns
//                 instead of re-running the render model on every append.
// SCROLL_UP_MAX — the active tab's scroll-up ceiling (also the runaway backstop).
export const STORE_WINDOW = 4000
export const STORE_SLACK = 500
export const SCROLL_UP_MAX = 16000

/** Trim the store to its last `keep` entries — the windowed store's memory cap.
 *
 *  Called only when the reader is at the BOTTOM, so the entries dropped (the
 *  oldest) are far above the viewport and their removal is invisible. The whole
 *  point is that the active tab, which eviction never touches, no longer holds
 *  an entire marathon transcript in the renderer heap (the OOM) — the tail is
 *  kept, older pages come back from the disk mirror on scroll-up.
 *
 *  CRITICAL: the dedup sets are rebuilt from the kept rows. Otherwise the
 *  scroll-up prepend or the next replay, which dedup on seen, would silently drop
 *  the very records they bring back — the history would be gone with no way
 *  back. Rebuilding (instead of deleting the dropped uuids) also covers every
 *  uuid folded into a merged bubble, and costs one pass per trim, not per row. */
export function trimTabToWindow(tabId: string, keep: number): boolean {
  const rows = heldRows(tabId)
  if (rows.length <= keep) return false
  const kept = rows.slice(rows.length - keep)
  trimGaps(tabId, kept)
  replaceRows(tabId, kept)
  return true
}

/** The OOM backstop, enforced in the signal layer on every append.
 *
 *  The reader-aware trim in JsonlViewer only ever runs for the ACTIVE tab — a
 *  mounted viewer, at the bottom. But `appendJsonlEntries` fires for EVERY tab:
 *  a background session mid-response keeps accumulating live entries with no
 *  viewer to trim it, so its store grew without bound. Two tabs like that (one
 *  active, one background) is exactly the reported crash — 10.6k entries across
 *  2 tabs, shared heap ~4GB, renderer dead with OUT_OF_MEMORY.
 *
 *  - Background tab: no reader, no viewport to disturb — trim straight to the
 *    window on every append. Switching to it later refills from the mirror.
 *  - Active tab: the viewer owns the reader-aware trim; here we only catch a
 *    genuine runaway past the scroll-up ceiling (live appends while parked far
 *    up), well above anything the viewer itself would hold. */
export function enforceTabCap(tabId: string): void {
  const { length } = heldRows(tabId)
  if (activeTabId.peek() === tabId) {
    if (length > SCROLL_UP_MAX + STORE_SLACK) {
      const place = tabScrollMemory.get(tabId)
      const key = !place?.atBottom && place?.anchor?.key
      const kept = key && keepReadingPlace(tabId, heldRows(tabId), SCROLL_UP_MAX, key)
      if (kept) replaceRows(tabId, kept)
      else trimTabToWindow(tabId, SCROLL_UP_MAX)
    }
  } else if (length > STORE_WINDOW + STORE_SLACK) {
    trimTabToWindow(tabId, STORE_WINDOW)
  }
}

/** Tabs whose store we dropped ourselves (memory eviction, compaction clear).
 *
 *  A cleared tab OWES a refill. Requesting one only when the store is EMPTY was
 *  not enough: a live entry arriving after the clear (a `/reload-skills` echo is
 *  enough) makes the store non-empty, so the refill was never asked for and the
 *  session stayed stripped of its history with no way back. A diagnostic from
 *  such a session showed 3 entries, all post-clear, and — decisively — an empty
 *  drop log: nothing had been rejected, nothing had arrived. */
const needsRefill = new Set<string>()

export function tabNeedsRefill(tabId: string): boolean {
  return needsRefill.has(tabId)
}

/** The tab lost rows it should show: it asks for them again. */
export function oweRefill(tabId: string): void {
  needsRefill.add(tabId)
}

/** Chats that show old rows: the newer ones did not reach this page yet. */
export const behindTabs = signal<ReadonlySet<string>>(new Set())

/** Newer rows of the tab went by this page: it asks for them, and says so. */
export function missedRows(tabId: string): void {
  needsRefill.add(tabId)
  if (!behindTabs.peek().has(tabId)) behindTabs.value = new Set([...behindTabs.peek(), tabId])
}

function settleRefill(tabId: string): void {
  needsRefill.delete(tabId)
  if (behindTabs.peek().has(tabId)) behindTabs.value = new Set([...behindTabs.peek()].filter(id => id !== tabId))
}

/** Does the tab still owe its conversation? It does when we dropped its store
 *  and no user or assistant row has come back since.
 *
 *  "The store is non-empty" is not the same thing. After a compaction clear the
 *  live tail keeps writing bookkeeping rows (mode, queue operations). They made
 *  the store non-empty within seconds, the post-compaction watchdog read that as
 *  "the replay landed", and a replay that had died mid-flight was never asked
 *  for again. */
export function tabOwesHistory(tabId: string): boolean {
  if (!needsRefill.has(tabId)) return false
  if (awaitsReplacement(tabId)) return true // the rows it shows are of the old transcript
  const entries = getJsonlEntries(tabId)
  return !entries.some((e) => e.type === 'user' || e.type === 'assistant')
}

/** Called once the tab has been topped up (or proven genuinely empty). */
export function clearRefillDebt(tabId: string): void {
  settleRefill(tabId)
}

// Bumped each time a tab's held transcript is wiped for a new one (a compact
// switching the CLI to a new file, a reseed). History paging state — the
// "start reached" verdict, the page cursor, a page in flight — belongs to one
// generation: a replacement starts it over and a late page of the old one is
// dropped (JsonlViewer).
const generationByTab = new Map<string, number>()
export function getJsonlGeneration(tabId: string): number {
  return generationByTab.get(tabId) ?? 0
}

/** The tab's transcript was wiped: the next one is a new generation. */
export function startGeneration(tabId: string): void {
  generationByTab.set(tabId, getJsonlGeneration(tabId) + 1)
}

export function forgetWindow(tabId: string): void {
  generationByTab.delete(tabId)
  settleRefill(tabId)
}
