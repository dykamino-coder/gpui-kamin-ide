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
import { anchorSpan, type ScrollAnchor } from '../components/jsonl-viewer/scroll-anchor'
import { heldRows } from './jsonl-store'
import { readingKey, storageOwner, type Owners } from './reading-key'
import { receivedPlaces } from './restored-places'
import { tabs } from './tabs'
import { vscodeApi } from '../lib/webview-api'

export interface TabScroll {
  changedAt?: number
  scrollTop: number
  atBottom: boolean
  /** The top visible row and its offset: the place that survives a rebuilt window. */
  anchor?: ScrollAnchor | null
}

/** As the page's own state keeps it: by tab, with the chat it was read in. */
type KeptPlace = TabScroll & { owner?: string }

const STATE_KEY = 'scroll'
const KEPT_TABS = 32
const SAVE_AFTER_MS = 150

function load(): Array<[string, KeptPlace]> {
  let saved: unknown
  try {
    saved = (vscodeApi.getState() as Record<string, unknown> | null | undefined)?.[STATE_KEY]
  } catch {
    return [] // no readable saved state: the page starts without saved places
  }
  if (!saved || typeof saved !== 'object') return []
  return Object.entries(saved as Record<string, KeptPlace>).filter(
    ([, place]) => typeof place?.scrollTop === 'number' && typeof place.atBottom === 'boolean',
  )
}

// Readers ask by live tab. Iteration and persistence use the captured owner.
class Places extends Map<string, TabScroll> {
  override get(tab: string) { return super.get(readingKey(tab)) }
  override has(tab: string) { return super.has(readingKey(tab)) }
  override delete(tab: string) { return super.delete(readingKey(tab)) }
}
const loaded = load()
export const tabScrollMemory = new Places(loaded.filter(([, place]) => !place.owner))
/** Left by the document before this one, for tabs this one does not know yet. */
const left = new Map(loaded.filter(([, place]) => place.owner))

/** A tab is known now: the place read in it, and in the same chat, is its place again. */
export function adoptPlaces(owners: Owners): void {
  for (const { id } of owners) {
    const kept = left.get(id)
    if (!kept) continue
    left.delete(id)
    const { owner, ...place } = kept
    if (owner === readingKey(id, owners)) restorePlaces([[id, place]], owners)
  }
}

/** The chat of a tab got its conversation id: its place is the chat's from now on, on the host too. */
export function namePlace(tab: string, chat: string): void {
  const get = (owner: string): TabScroll | undefined => Map.prototype.get.call(tabScrollMemory, owner)
  const place = get(tab)
  if (!place) return
  Map.prototype.delete.call(tabScrollMemory, tab)
  dirty.delete(tab)
  if ((get(chat)?.changedAt ?? 0) > (place.changedAt ?? 0)) return
  tabScrollMemory.set(chat, place)
  dirty.set(chat, tab)
  saveTimer ??= setTimeout(save, SAVE_AFTER_MS)
}

/** The tabs these chats were read in are closed: the host keeps their places. */
export function endPlaces(owners: readonly string[]): void {
  for (const owner of owners) Map.prototype.delete.call(tabScrollMemory, owner)
}

/** By tab: a chat of the same id in another tab can belong to another connection. */
function keptPlaces(): Record<string, KeptPlace> {
  const kept: [string, KeptPlace][] = [...left]
  const open = tabs.peek().filter(t => t.conversationId)
  for (const [owner, place] of tabScrollMemory) {
    if (!owner.startsWith('chat:')) kept.push([owner, place])
    else for (const t of open) if ('chat:' + t.conversationId === owner) kept.push([t.id, { ...place, owner }])
  }
  return Object.fromEntries(kept.slice(-KEPT_TABS))
}

let saveTimer: ReturnType<typeof setTimeout> | undefined

let writePlaces: ((layout: LayoutState) => void) | undefined
/** The changed places by owner, with the tab that shows the rows of each. */
const dirty = new Map<string, string>()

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

let placeSaved = true
export function save(): boolean {
  if (saveTimer === undefined && placeSaved) return true
  clearTimeout(saveTimer)
  saveTimer = undefined
  for (const [owner, tab] of dirty) {
    const anchor = Map.prototype.get.call(tabScrollMemory, owner)?.anchor as ScrollAnchor | null | undefined
    const span = anchor && anchorSpan(heldRows(tab), anchor.key)
    if (span) anchor.span = span
  }
  const places = [...tabScrollMemory].filter(([id]) => dirty.has(id))
    .map(([id, place]): [string, TabScroll] => [storageOwner(id), place])
  dirty.clear()
  if (places.length) writePlaces?.({ reading: { places } })
  try {
    const state = (vscodeApi.getState() as Record<string, unknown> | null | undefined) ?? {}
    vscodeApi.setState({ ...state, [STATE_KEY]: keptPlaces() })
    placeSaved = true
  } catch (error) {
    // A document already handing off its final state refuses new writes.
    console.warn('[bridge] reading place not saved', error)
    placeSaved = false
  }
  return placeSaved
}

/** Remember where the reader is in a tab; the newest place moves to the end. */
export function rememberScroll(tabId: string, place: TabScroll): void {
  const owner = readingKey(tabId)
  if (!place.atBottom || !tabScrollMemory.get(tabId)?.atBottom) dirty.set(owner, tabId)
  tabScrollMemory.delete(tabId)
  tabScrollMemory.set(owner, { ...place, changedAt: Date.now() })
  for (const oldest of tabScrollMemory.keys()) {
    if (tabScrollMemory.size <= KEPT_TABS) break
    dirty.delete(oldest)
    Map.prototype.delete.call(tabScrollMemory, oldest)
  }
  saveTimer ??= setTimeout(save, SAVE_AFTER_MS)
}
