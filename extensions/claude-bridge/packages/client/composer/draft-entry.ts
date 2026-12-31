// What the draft client holds for one tab: the host's state and the text not saved yet.
import { withReturned, type ReturnedBlock } from '@kamin/bridge-submissions'
import { equal } from './draft-copy.js'
import { emptyDraft, type ReturnedOver, type WorkspaceDraft, type WorkspaceDraftState } from './draft.js'

export type DraftStatus = 'loading' | 'saved' | 'saving' | 'conflict' | 'unsaved'
export interface DraftWrite { base: number; value: WorkspaceDraft; over?: number | undefined }
export interface DraftEntry {
  state: WorkspaceDraftState; loaded: boolean; desired?: WorkspaceDraft | undefined; serial: number
  seen: number // the newest revision the host named, even one this page could not take
  flight?: undefined | DraftWrite; writes: DraftWrite[]; blocked: boolean; status: DraftStatus
  /** The text goes on from revision `base`: only returned messages were written since. Those up to
   *  revision `upTo` have met it, and the ones the person took back are the `block` before it. */
  over?: { base: number; upTo: number; block?: ReturnedBlock | undefined } | undefined
  reading?: undefined | { promise: Promise<void> }
  /** What the page before this one kept, shown and typed on before the host is read. */
  kept?: DraftChoice | undefined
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

/** The revision the page's unsaved text was typed over. */
export const typedOver = (entry: DraftEntry): number => entry.over?.base ?? entry.state.revision

/** What came back over revision `base`, as it stands in the draft. */
export function returnedSince(base: number, { returned = [] }: Partial<ReturnedOver>): WorkspaceDraft | undefined {
  let since: ReturnType<typeof withReturned> | undefined
  for (const { revision, value } of returned) if (revision > base) since = withReturned(since?.draft ?? emptyDraft(), value, since?.block)
  return since?.draft
}

export interface Joined { value: WorkspaceDraft; over: NonNullable<DraftEntry['over']> }
/** The unsaved text with what the person took back in front of it, when only returned messages were
 *  written since revision `base`. Undefined: another page wrote the draft, and the person has to choose. */
export function besideReturned(entry: DraftEntry, base: number, { over, returned = [] }: Partial<ReturnedOver>): Joined | undefined {
  if (!entry.desired || choosing(entry) || over === undefined || base < over) return undefined
  const met = entry.over?.upTo ?? base
  let draft = entry.desired, block = entry.over?.block
  for (const { revision, value, asked } of returned) if (asked && revision > met) ({ draft, block } = withReturned(draft, value, block))
  return { value: draft, over: { base, upTo: entry.state.revision, block } }
}
// An unresolved choice has two independent values. Only the workspace value
// participates in CAS. The page remembers its own input, even a clear after Send.
// Text the host could not take yet is remembered the same way, so a reload keeps it.
export interface DraftChoice {
  revision: number
  local: WorkspaceDraft
  /** The host has yet to confirm `local` over `revision`. */
  unsaved?: boolean | undefined
  /** The revision it was typed over, when messages returned into the draft since. */
  over?: number | undefined
  /** The text on its way to the host then: the next revision may be only that. */
  sent?: WorkspaceDraft | undefined
}
export interface DraftChoices {
  read(id: string): DraftChoice | undefined
  write(id: string, choice: DraftChoice | undefined): void
}
export const choosing = (entry: DraftEntry) => entry.status === 'conflict'

export function recoverChoice(id: string, entry: DraftEntry, choices?: DraftChoices): boolean {
  if (!choices || entry.loaded || (entry.desired !== undefined && !entry.kept)) return false
  const shown = entry.kept && entry.desired
  const saved = entry.kept && shown ? { ...entry.kept, local: shown } : choices.read(id)
  entry.kept = undefined
  if (shown && equal(shown, entry.state.value)) {
    // The save had arrived, only its answer was lost: the input shows it already.
    Object.assign(entry, { desired: undefined, over: undefined, loaded: true, status: 'saved' })
    return true
  }
  if (!saved || (saved.unsaved && equal(saved.local, entry.state.value))) return false
  // Nobody else wrote the draft since the save failed: the text goes on from there.
  const base = saved.over ?? saved.revision
  entry.desired = saved.local
  if (saved.over !== undefined) entry.over = { base, upTo: saved.revision }
  const joined = saved.unsaved ? besideReturned(entry, base, entry.state) : undefined
  const own = !!saved.sent && entry.state.revision === saved.revision + 1 && equal(saved.sent, entry.state.value)
  // A fresh host can have forgotten that it cleared the field after Send.
  const goesOn = !!joined || (!!saved.unsaved && (own || saved.revision === entry.state.revision || vacant(entry.state.value)))
  Object.assign(entry, { desired: joined?.value ?? saved.local, over: joined?.over })
  entry.status = goesOn ? 'unsaved' : 'conflict'
  entry.failures = goesOn ? 1 : 0
  entry.loaded = true
  entry.blocked = !goesOn
  if (!shown || !equal(shown, entry.desired)) for (const apply of entry.listeners) apply(entry.desired)
  return true
}

export function rememberChoice(id: string, entry: DraftEntry, choices?: DraftChoices): void {
  if (!choices) return
  const { desired: local, kept, state: { revision } } = entry
  if (!local) {
    if (entry.status === 'saved') choices.write(id, undefined)
    return
  }
  if (kept) return choices.write(id, { ...kept, local, sent: kept.sent === local ? undefined : kept.sent })
  if (choosing(entry)) return choices.write(id, { revision, local })
  // While a previous edit travels, either it or the base revision can be
  // waiting on the host when the next page opens. Keep even a clear.
  const last = entry.writes.at(-1)
  const sent = last?.base === revision && !equal(last.value, local) ? last.value : undefined
  choices.write(id, { revision, local, unsaved: true, over: entry.over?.base, sent })
}

/** Text the page before this one could not save stands in the input at once: the
 *  person may go on typing before the host has answered. */
export function showKept(id: string, entry: DraftEntry, choices?: DraftChoices): void {
  if (!choices || entry.loaded || entry.desired !== undefined) return
  const kept = choices.read(id)
  // The last edit itself may be in flight. Remember it separately in memory
  // before typing can replace it, without storing the whole draft twice.
  if (kept?.unsaved) Object.assign(entry, { kept: { ...kept, sent: kept.sent ?? kept.local }, desired: kept.local })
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
