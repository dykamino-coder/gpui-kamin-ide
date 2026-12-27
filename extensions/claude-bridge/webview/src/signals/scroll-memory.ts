// Per-tab reading place for the JSONL chat viewer.
//
// Saved on every scroll event, restored on tab switch. `atBottom` is the
// authoritative pin state: when true, "restore" means snap to the new bottom
// (the tab may have grown while we were away), otherwise we set scrollTop to
// the saved row anchor (falling back to the saved offset when that row is gone).
//
// The native host replaces the chat document when the user switches chats and
// hands the next document only the page's saved state. A place kept in page
// memory alone was gone on return, so the memory also lives in that state,
// written once the scrolling settles, for the most recently read chats.

import type { LayoutState } from '@kamin/bridge-contracts/types'
import type { ScrollAnchor } from '../components/jsonl-viewer/scroll-anchor'
import { readingKey, storageOwner, type Owners } from './reading-key'
import { receivedPlaces } from './restored-places'
import { vscodeApi } from '../lib/webview-api'

export interface TabScroll {
  changedAt?: number
  scrollTop: number
  atBottom: boolean
  /** The top visible row and its offset: the place that survives a rebuilt window. */
  anchor?: ScrollAnchor | null
}

const STATE_KEY = 'scroll'
const KEPT_TABS = 32
const SAVE_AFTER_MS = 150

function load(): Array<[string, TabScroll]> {
  let saved: unknown
  try {
    saved = (vscodeApi.getState() as Record<string, unknown> | null | undefined)?.[STATE_KEY]
  } catch {
    return [] // no readable saved state: the page starts without saved places
  }
  if (!saved || typeof saved !== 'object') return []
  return Object.entries(saved as Record<string, TabScroll>).filter(
    ([, place]) => typeof place?.scrollTop === 'number' && typeof place.atBottom === 'boolean',
  )
}

// Readers ask by live tab. Iteration and persistence use the captured owner.
class Places extends Map<string, TabScroll> {
  override get(tab: string) { return super.get(readingKey(tab)) }
  override has(tab: string) { return super.has(readingKey(tab)) }
  override delete(tab: string) { return super.delete(readingKey(tab)) }
}
export const tabScrollMemory = new Places(load())

let saveTimer: ReturnType<typeof setTimeout> | undefined

let writePlaces: ((layout: LayoutState) => void) | undefined
const dirty = new Set<string>()

export function bindPlaces(write?: typeof writePlaces): void {
  writePlaces = write
}

export function restorePlaces(saved: NonNullable<LayoutState['reading']>['places'], owners?: Owners): void {
  if (!saved?.length) return
  // Native document state can be older than the place another window sent.
  const all = new Map(tabScrollMemory)
  const received: string[] = []
  for (const [tab, place] of saved) {
    const id = readingKey(tab, owners)
    const previous = all.get(id)
    if (previous && (place.changedAt ?? 0) <= (previous.changedAt ?? 0)) continue
    all.set(id, place)
    if (readingKey(tab) === id) received.push(tab)
  }
  tabScrollMemory.clear()
  const recent = [...all].sort((a, b) => (a[1].changedAt ?? 0) - (b[1].changedAt ?? 0))
  for (const [id, place] of recent.slice(-KEPT_TABS)) tabScrollMemory.set(id, place)
  receivedPlaces(received)
}

export function save(): void {
  if (saveTimer === undefined) return
  clearTimeout(saveTimer)
  saveTimer = undefined
  const places = [...tabScrollMemory].filter(([id]) => dirty.has(id))
    .map(([id, place]): [string, TabScroll] => [storageOwner(id), place])
  dirty.clear()
  if (places.length) writePlaces?.({ reading: { places } })
  try {
    const state = (vscodeApi.getState() as Record<string, unknown> | null | undefined) ?? {}
    vscodeApi.setState({ ...state, [STATE_KEY]: Object.fromEntries(tabScrollMemory) })
  } catch (error) {
    // A document already handing off its final state refuses new writes.
    console.warn('[bridge] reading place not saved', error)
  }
}

/** Remember where the reader is in a tab; the newest place moves to the end. */
export function rememberScroll(tabId: string, place: TabScroll): void {
  const owner = readingKey(tabId)
  if (!place.atBottom || !tabScrollMemory.get(tabId)?.atBottom) dirty.add(owner)
  tabScrollMemory.delete(tabId)
  tabScrollMemory.set(owner, { ...place, changedAt: Date.now() })
  for (const oldest of tabScrollMemory.keys()) {
    if (tabScrollMemory.size <= KEPT_TABS) break
    dirty.delete(oldest)
    Map.prototype.delete.call(tabScrollMemory, oldest)
  }
  saveTimer ??= setTimeout(save, SAVE_AFTER_MS)
}
