// What the draft client holds for one tab: the host's state and the text not saved yet.
import { emptyDraft, type WorkspaceDraft, type WorkspaceDraftState } from './draft.js'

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
