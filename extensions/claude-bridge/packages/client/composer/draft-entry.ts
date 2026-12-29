// What the draft client holds for one tab: the host's state and the text not saved yet.
import { withReturned } from '@kamin/bridge-submissions'
import { equal } from './draft-copy.js'
import { emptyDraft, type WorkspaceDraft, type WorkspaceDraftState, type WorkspaceDraftWireState } from './draft.js'

/** `returned`: a refused message came back while this page held newer unsaved text. */
export type DraftStatus = 'loading' | 'saved' | 'saving' | 'conflict' | 'unsaved' | 'returned'
export interface DraftWrite { base: number; value: WorkspaceDraft }
export interface DraftEntry {
  state: WorkspaceDraftState; loaded: boolean; desired?: WorkspaceDraft | undefined; serial: number
  seen: number // the newest revision the host named, even one this page could not take
  flight?: undefined | DraftWrite; writes: DraftWrite[]; blocked: boolean; status: DraftStatus; returned?: WorkspaceDraft | undefined
  reading?: undefined | { promise: Promise<void> }
  failures: number // exchanges that failed since the draft was last saved
  retry?: undefined | { timer: ReturnType<typeof setTimeout>; soon: boolean }
  listeners: Set<(value: WorkspaceDraft) => void>
}

export const newDraftEntry = (): DraftEntry => ({
  state: { revision: 0, value: emptyDraft() }, loaded: false, serial: 0, seen: 0,
  writes: [], failures: 0, blocked: false, status: 'loading', listeners: new Set(),
})

/** An empty input holds nothing to protect: the clear after Send, the page's or the host's,
 *  never competes with the text that comes next. */
export const vacant = (value: WorkspaceDraft): boolean => !value.text && !value.attachments.length

/** What a page holding unsaved text is offered back: the host put a refused message into the
 *  draft before that text reached it (no other page wrote it). Returns that follow each other
 *  keep their order. Undefined: another page wrote the draft. */
export function offeredReturn(entry: DraftEntry, incoming: WorkspaceDraftWireState): WorkspaceDraft | undefined {
  if (!incoming.returned || entry.status === 'conflict') return undefined
  const prior = entry.status === 'returned' ? entry.returned : undefined
  return prior ? withReturned(prior, incoming.returned, { text: prior.text, attachments: prior.attachments.length }).draft : incoming.returned
}

// An unresolved choice has two independent values. Only the workspace value
// participates in CAS. The page remembers its own input, even a clear after Send.
// Text the host could not take yet is remembered the same way, so a reload keeps it.
export interface DraftChoice {
  revision: number
  local: WorkspaceDraft
  returned?: WorkspaceDraft | undefined
  /** Not a choice: the save of `local` over `revision` failed. */
  unsaved?: boolean | undefined
}
export interface DraftChoices {
  read(id: string): DraftChoice | undefined
  write(id: string, choice: DraftChoice | undefined): void
}
export const choosing = (entry: DraftEntry) => entry.status === 'returned' || entry.status === 'conflict'

export function recoverChoice(id: string, entry: DraftEntry, choices?: DraftChoices): boolean {
  if (!choices || entry.loaded || entry.desired !== undefined) return false
  const saved = choices.read(id)
  if (!saved || (saved.unsaved && equal(saved.local, entry.state.value))) return false
  // Nobody wrote the draft since the save failed: the text goes on from there.
  const goesOn = !!saved.unsaved && saved.revision === entry.state.revision
  // A newer shared revision cannot be discarded as if it were the old offer.
  entry.returned = saved.revision === entry.state.revision ? saved.returned : undefined
  entry.status = entry.returned ? 'returned' : goesOn ? 'unsaved' : 'conflict'
  entry.failures = goesOn ? 1 : 0
  entry.desired = saved.local
  entry.loaded = true
  entry.blocked = !goesOn
  for (const apply of entry.listeners) apply(saved.local)
  return true
}

export function rememberChoice(id: string, entry: DraftEntry, choices?: DraftChoices): void {
  if (!choices) return
  const unsaved = !choosing(entry) && (entry.status === 'unsaved' || entry.failures > 0)
  if ((choosing(entry) || unsaved) && entry.desired)
    choices.write(id, { revision: entry.state.revision, local: entry.desired, returned: entry.returned, ...(unsaved && { unsaved }) })
  else if (entry.status === 'saved') choices.write(id, undefined)
}

/** Reconcile uncertain writes by reading. A choice the person has not made stays theirs. */
export function disconnectDraft(entry: DraftEntry): void {
  entry.serial++
  entry.reading = undefined
  entry.flight = undefined
  if (entry.desired === undefined) return
  entry.blocked = true
  if (!choosing(entry)) entry.status = 'unsaved'
}
