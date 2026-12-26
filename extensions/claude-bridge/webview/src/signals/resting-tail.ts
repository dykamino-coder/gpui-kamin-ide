// What a chat keeps while its reader rests at the end: the current turn and a
// margin of earlier ones above it. The rest of the history is one page request
// away, as after a reload, so a chat left open for a week costs what a freshly
// opened one does. Records differ in size by a factor of thousands (one edit of
// a long file is tens of kilobytes), so both their number and size are bounded.
import { dropRenderModelCache } from './render-models'
import { isPromptRow, projectTaskRows } from '@kamin/bridge-client/chat-view'
import type { JsonlEntryData } from '../types/jsonl'
import { tasksListedTo } from './all-segments'
import { heldConversation } from './archived-view'
import { trimGaps } from './history-gaps'
import { heldRows, jsonlEntriesByTab, replaceRows } from './jsonl-store'
import { STORE_WINDOW } from './jsonl-window'
import { tabScrollMemory } from './scroll-memory'
import { activeTabId } from './tabs'

/** The margin above the current turn, and the least worth letting go at once. */
export const MARGIN_ROWS = 200
export const MARGIN_CHARS = 1_000_000
/** The current turn stays whole up to this size (and STORE_WINDOW rows). */
export const TURN_CHARS = 16_000_000

const sizes = new WeakMap<object, number>()

/** Characters of text a record holds. */
export function recordChars(row: object): number {
  let size = sizes.get(row)
  if (size === undefined) sizes.set(row, (size = textIn(row)))
  return size
}

function textIn(value: unknown): number {
  if (typeof value === 'string') return value.length
  if (!value || typeof value !== 'object') return 0
  let sum = 0
  for (const part of Object.values(value)) sum += textIn(part)
  return sum
}

const startsTurn = (row: JsonlEntryData) => !row.isSidechain && !row.subagentId && isPromptRow(row)

/** The first record to keep. `cover`: the first one the screen needs.
 *  0 when letting go would free too little to be worth a new render. */
export function restingStart(rows: readonly JsonlEntryData[], cover = rows.length): number {
  let start = 0
  let turn = rows.length
  let turns = 0
  let count = 0
  let chars = 0
  for (let i = rows.length - 1; i >= 0; i--) {
    count++
    chars += recordChars(rows[i]!)
    if (count > (turns ? MARGIN_ROWS : STORE_WINDOW) || chars > (turns ? MARGIN_CHARS : TURN_CHARS)) {
      // Whole turns above the current one; a part of a turn only when none fits.
      start = turns < 2 ? i + 1 : turn
      break
    }
    if (!startsTurn(rows[i]!)) continue
    turn = i
    if (!turns++) count = chars = 0
  }
  start = Math.min(start, cover)
  let freed = 0
  for (let i = 0; i < start && freed < MARGIN_CHARS; i++) freed += recordChars(rows[i]!)
  return start >= MARGIN_ROWS || freed >= MARGIN_CHARS ? start : 0
}

/** The first record with a task the server's index does not hold yet: the Todos
 *  and Plan panels read it from here. */
function firstOwnTask(tabId: string, rows: readonly JsonlEntryData[], end: number): number {
  const indexed = tasksListedTo(tabId)
  for (let i = 0; i < end; i++) {
    const row = rows[i]!
    if ((row._pos ?? Infinity) >= indexed && projectTaskRows([row]).length) return i
  }
  return end
}

/** Lets go of the history a reader at the end does not see. */
export function restTab(tabId: string, cover?: number): boolean {
  if (heldConversation(tabId)) return false // the tab shows an archived part
  const rows = heldRows(tabId)
  const wanted = restingStart(rows, cover)
  const start = firstOwnTask(tabId, rows, wanted)
  if (!start || (start < wanted && start < MARGIN_ROWS)) return false
  // The render models and tool results of the released records would keep them.
  dropRenderModelCache(tabId)
  const kept = rows.slice(start)
  trimGaps(tabId, kept)
  replaceRows(tabId, kept)
  return true
}

/** A chat nobody looks at is measured again after this many new records. */
const CHECK_EVERY = 50
const nextCheck = new Map<string, number>()

/** The same for a chat in the background, as its records arrive. One left in the
 *  middle of its history keeps that place. */
export function restInBackground(tabId: string): void {
  if (activeTabId.peek() === tabId || tabScrollMemory.get(tabId)?.atBottom === false) return
  const { length } = heldRows(tabId)
  const due = nextCheck.get(tabId)
  if (due !== undefined && length < due && length > due - 2 * CHECK_EVERY) return
  restTab(tabId)
  nextCheck.set(tabId, heldRows(tabId).length + CHECK_EVERY)
}

const REST_AFTER_MS = 3000
let resting: ReturnType<typeof setTimeout> | undefined

/** The same for the chats the reader has left. One opened for a moment never
 *  rested at its end, and kept what its replay brought until new records came.
 *  One chat in a task: their records are read through. */
export function restLeftTabs(): void {
  const next = (left: string[]): void => {
    const tab = left.pop()
    resting = tab === undefined ? undefined : setTimeout(next, 0, left)
    if (tab !== undefined) restInBackground(tab)
  }
  resting ??= setTimeout(() => next([...jsonlEntriesByTab.peek().keys()]), REST_AFTER_MS)
}

export function forgetResting(tabId: string): void {
  nextCheck.delete(tabId)
}
