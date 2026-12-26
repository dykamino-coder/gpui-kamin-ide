// The rows each tab holds, and which transcript rows those are. Shared by the
// transcript writers and the queue reader without importing one another.
import { computed, signal, type ReadonlySignal } from '@preact/signals'
import { replayKeys } from '@kamin/bridge-client/transcript'
import type { JsonlEntryData } from '../types/jsonl'
import { bumpStructureVersion, getJsonlStructureVersion } from './jsonl-structure'

export const jsonlEntriesByTab = signal<Map<string, JsonlEntryData[]>>(new Map())

// The page's own store, readable from outside (DevTools, browser tests). It is
// computed on each read: nothing here keeps a closed chat's rows in memory.
if (typeof window !== 'undefined') {
  Object.defineProperty(window, '__jsonlEntries', {
    configurable: true,
    get: () => Object.fromEntries(jsonlEntriesByTab.peek()),
  })
}

const NO_ROWS: JsonlEntryData[] = []
export const heldRows = (tabId: string): readonly JsonlEntryData[] => jsonlEntriesByTab.peek().get(tabId) ?? NO_ROWS

// Which rows a tab shows, as a number: a signal keeps its last value, and the
// rows themselves would stay in memory after the tab let them go.
const rowNumbers = new WeakMap<JsonlEntryData[], number>()
let lastRowNumber = 0
const shownRows = new Map<string, ReadonlySignal<string>>()

/** The rows of one tab. The reader is told when these change, not when another
 *  chat gets a row, as a reader of `jsonlEntriesByTab` is. */
export function getJsonlEntries(tabId: string): JsonlEntryData[] {
  let shown = shownRows.get(tabId)
  if (!shown) {
    shown = computed(() => {
      const rows = jsonlEntriesByTab.value.get(tabId)
      if (!rows) return ''
      let number = rowNumbers.get(rows)
      if (!number) rowNumbers.set(rows, (number = ++lastRowNumber))
      return `${number}:${getJsonlStructureVersion(tabId)}`
    })
    shownRows.set(tabId, shown)
  }
  void shown.value
  return jsonlEntriesByTab.peek().get(tabId) ?? NO_ROWS
}

/** The tab closed. */
export function forgetShownRows(tabId: string): void {
  shownRows.delete(tabId)
}

// INVARIANT: a tab's seen set holds exactly the uuids its store holds (including
// every uuid folded into a merged assistant bubble). Every path that removes
// rows rebuilds it from what is left (`reindexSeen`), so a row that left the
// store is re-admitted when a replay or a page brings it back. A uuid that
// stays "seen" without its row rejects the whole replayed conversation as
// `uuid-dup`, and the chat stays blank while the console shows everything.
export const jsonlSeenUuidsByTab = signal<Map<string, Set<string>>>(new Map())
// Per-tab dedup keys of the uuid-less rows (mode / permission-mode /
// queue-operation). The key is the row's file position `_pos`, which is the same
// on every delivery of that line. `_ord` is only a fallback: every server replay
// re-tags it from a global counter, so an `_ord` key let each reattach or
// reconnect replay store the same uuid-less rows again. Same invariant as the
// uuid set. Non-reactive: pure bookkeeping, reset in clearJsonlEntries.
const seenRowKeysByTab = new Map<string, Set<string>>()

/** The rows a tab holds, by uuid and by file position, to add the new ones to. */
export function seenRows(tabId: string): { uuids: Set<string>; keys: Set<string> } {
  let uuids = jsonlSeenUuidsByTab.peek().get(tabId)
  if (!uuids) publishSeen(tabId, (uuids = new Set()))
  let keys = seenRowKeysByTab.get(tabId)
  if (!keys) seenRowKeysByTab.set(tabId, (keys = new Set()))
  return { uuids, keys }
}

function publishSeen(tabId: string, uuids: Set<string>): void {
  jsonlSeenUuidsByTab.value = new Map(jsonlSeenUuidsByTab.peek()).set(tabId, uuids)
}

/** Shows `rows` in the tab. They changed from the row `from` on (Infinity: rows
 *  were only added after the held ones), `prepended` of them before the held ones. */
export function showRows(tabId: string, rows: JsonlEntryData[], from = 0, prepended = 0): void {
  bumpStructureVersion(tabId, from, prepended)
  jsonlEntriesByTab.value = new Map(jsonlEntriesByTab.peek()).set(tabId, rows)
}

/** Shows `rows` in place of the held ones, some of which are gone. */
export function replaceRows(tabId: string, rows: JsonlEntryData[]): void {
  const { seen, keys } = replayKeys(rows)
  publishSeen(tabId, seen)
  seenRowKeysByTab.set(tabId, keys)
  showRows(tabId, rows)
}

/** The tab holds nothing any more. */
export function dropRows(tabId: string): void {
  bumpStructureVersion(tabId)
  const rows = new Map(jsonlEntriesByTab.peek())
  rows.delete(tabId)
  jsonlEntriesByTab.value = rows
  const seen = new Map(jsonlSeenUuidsByTab.peek())
  seen.delete(tabId)
  jsonlSeenUuidsByTab.value = seen
  seenRowKeysByTab.delete(tabId)
}
