// What the draft client holds for one tab: the host's state and the text not saved yet.
import { withReturned } from '@kamin/bridge-submissions'
import { emptyDraft, type WorkspaceDraft, type WorkspaceDraftState, type WorkspaceDraftWireState } from './draft.js'

/** `returned`: a refused message came back while this page held newer unsaved text. */
export type DraftStatus = 'loading' | 'saved' | 'saving' | 'conflict' | 'unsaved' | 'returned'
export interface DraftEntry {
  state: WorkspaceDraftState; loaded: boolean; desired?: WorkspaceDraft | undefined; serial: number
  seen: number // the newest revision the host named, even one this page could not take
  flight?: undefined | { base: number; value: WorkspaceDraft }; blocked: boolean; status: DraftStatus; returned?: WorkspaceDraft | undefined
  reading?: undefined | { promise: Promise<void> }
  listeners: Set<(value: WorkspaceDraft) => void>
}

export const newDraftEntry = (): DraftEntry => ({
  state: { revision: 0, value: emptyDraft() }, loaded: false, serial: 0, seen: 0,
  blocked: false, status: 'loading', listeners: new Set(),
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
