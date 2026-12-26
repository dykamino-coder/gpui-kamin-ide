// A transcript that takes the place of the one a tab shows: a compaction, or a
// server that sends the chat again from its start. The shown rows stay until the
// new ones are all here and change in one step. Wiped first, the chat went empty
// and then waited behind the loading cover until its new rows were prepared.
import { nameHistory } from './history-gaps'
import type { JsonlEntryData } from '../types/jsonl'

/** A replay can die on its way (a reconnection, the next compaction). After this
 *  the new rows show as they come: live ones are among them. */
const WHOLE_MS = 2_500

type Rows = JsonlEntryData[]
/** Makes what the drawing of `rows` needs, then calls `done`. */
type Prepare = (tabId: string, rows: Rows, done: () => void) => void
/** Shows `rows` in place of the held ones. `ended`: these are all of them. */
type Swap = (rows: Rows, ended: boolean, historyId?: string) => void
interface Replacement {
  /** The host said something of the new transcript. */
  historyId?: string
  answered: boolean
  readonly rows: Rows
  readonly swap: Swap
  readonly timer: ReturnType<typeof setTimeout>
  late: boolean
  ended: boolean
  preparing: boolean
}
const replacements = new Map<string, Replacement>()
let prepare: Prepare | undefined

/** The view that draws the chats of this page prepares their new rows. */
export function prepareReplacements(by: Prepare): () => void {
  prepare = by
  return () => {
    if (prepare === by) prepare = undefined
  }
}

/** The tab shows a transcript that is over, and waits for the next one. */
export const awaitsReplacement = (tabId: string): boolean => replacements.has(tabId)

export function startReplacement(tabId: string, swap: Swap): void {
  forgetReplacement(tabId)
  const timer = setTimeout(() => {
    replacement.late = true
    showWhatCame(tabId, replacement)
  }, WHOLE_MS)
  const replacement: Replacement = { answered: false, rows: [], swap, timer, late: false, ended: false, preparing: false }
  replacements.set(tabId, replacement)
}

/** Rows of the next transcript. False when the tab waits for none: they are its own. */
export function heldForReplacement(tabId: string, rows: readonly JsonlEntryData[]): boolean {
  const replacement = replacements.get(tabId)
  if (!replacement) return false
  for (const row of rows) replacement.rows.push(row)
  if (replacement.late) showWhatCame(tabId, replacement)
  return true
}

/** The replay ended: the next transcript is whole, also when it has no row. */
function endReplacement(tabId: string): void {
  const replacement = replacements.get(tabId)
  if (!replacement) return
  replacement.ended = true
  show(tabId, replacement)
}

/** What the host says of the transcript that comes. */
export function noteReplacementStatus(tabId: string, complete: boolean, historyId?: string): void {
  const replacement = replacements.get(tabId)
  if (historyId) {
    if (replacement) replacement.historyId = historyId
    else nameHistory(tabId, historyId)
  }
  if (replacement) replacement.answered = true
  if (complete) endReplacement(tabId)
}

/** A snapshot is over. One that said nothing of the tab's transcript has none for it. */
export function endUnanswered(tabId: string): void {
  if (replacements.get(tabId)?.answered === false) endReplacement(tabId)
}

export function forgetReplacement(tabId: string): void {
  clearTimeout(replacements.get(tabId)?.timer)
  replacements.delete(tabId)
}

/** The live tail writes bookkeeping rows within seconds: they are no conversation to show. */
function showWhatCame(tabId: string, replacement: Replacement): void {
  if (replacement.rows.some((row) => row.type === 'user' || row.type === 'assistant')) show(tabId, replacement)
}

function show(tabId: string, replacement: Replacement): void {
  if (replacement.preparing) return
  replacement.preparing = true
  const { rows, swap } = replacement
  const done = (): void => {
    if (replacements.get(tabId) !== replacement) return // wiped, or replaced again meanwhile
    forgetReplacement(tabId)
    swap(rows, replacement.ended, replacement.historyId)
  }
  if (prepare) prepare(tabId, rows, done)
  else done()
}
