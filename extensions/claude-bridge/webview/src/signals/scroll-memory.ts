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

import type { ScrollAnchor } from '../components/jsonl-viewer/scroll-anchor'
import { vscodeApi } from '../lib/webview-api'

export interface TabScroll {
  scrollTop: number
  atBottom: boolean
  /** РќРёР¶РЅСЏСЏ РІРёРґРёРјР°СЏ СЃС‚СЂРѕРєР° Рё РµС‘ СЃРјРµС‰РµРЅРёРµ РїСЂРё РїРµСЂРµСЃС‚СЂРѕРµРЅРёРё РѕРєРЅР°. */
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

export const tabScrollMemory = new Map<string, TabScroll>(load())

let saveTimer: ReturnType<typeof setTimeout> | undefined

function save(): void {
  saveTimer = undefined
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
  tabScrollMemory.delete(tabId)
  tabScrollMemory.set(tabId, place)
  for (const oldest of tabScrollMemory.keys()) {
    if (tabScrollMemory.size <= KEPT_TABS) break
    tabScrollMemory.delete(oldest)
  }
  saveTimer ??= setTimeout(save, SAVE_AFTER_MS)
}
