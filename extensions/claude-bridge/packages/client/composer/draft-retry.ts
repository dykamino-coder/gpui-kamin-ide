// A failed exchange with the host is no decision: the draft is read again and the text goes on from it.
import { RECONNECT_BASE_MS, reconnectDelay } from '../transport/policy.js'
import { equal } from './draft-copy.js'
import { choosing, type DraftEntry, type DraftWrite } from './draft-entry.js'
import type { WorkspaceDraftState } from './draft.js'

/** Writes whose outcome this page may never learn; a lost answer is not another page's edit. */
const KEPT_WRITES = 16
export function noteWrite(entry: DraftEntry, write: DraftWrite): void {
  entry.writes = [...entry.writes.filter(({ base }) => base === write.base), write].slice(-KEPT_WRITES)
}
/** The write of this page that the host's state is. */
export const landed = (entry: DraftEntry, state: WorkspaceDraftState): DraftWrite | undefined =>
  [entry.flight, ...entry.writes].find(write => write && state.revision === write.base + 1 && equal(state.value, write.value))
/** Nobody else wrote the draft since this page held it: its text goes on from `state`. */
export const goesOn = (entry: DraftEntry, state: WorkspaceDraftState): boolean =>
  entry.loaded && state.revision >= entry.seen &&
  (!!landed(entry, state) || (state.revision === entry.state.revision && equal(state.value, entry.state.value)))

/** One timer per draft, with the session link's backoff. Nothing here knows why the exchange failed. */
export class DraftRetries {
  /** The workspace is away: its return starts the next try. */
  away = false
  constructor(private again: (id: string, entry: DraftEntry) => void) {}

  failed(id: string, entry: DraftEntry): void {
    entry.blocked = true
    entry.status = 'unsaved'
    this.arm(id, entry, reconnectDelay(entry.failures++))
  }
  /** New text does not wait for a long pause to end, and never asks more than once a second. */
  edited(id: string, entry: DraftEntry): void {
    if (entry.retry && !entry.retry.soon) this.arm(id, entry, RECONNECT_BASE_MS)
  }
  /** Saved, or the person has to choose: there is nothing to try. */
  settle(entry: DraftEntry): void {
    if (entry.status !== 'saved' && !choosing(entry)) return
    entry.failures = 0
    this.stop(entry)
  }
  stop(entry: DraftEntry): void {
    clearTimeout(entry.retry?.timer)
    entry.retry = undefined
  }
  private arm(id: string, entry: DraftEntry, wait: number): void {
    this.stop(entry)
    entry.retry = { soon: wait <= RECONNECT_BASE_MS, timer: setTimeout(() => {
      entry.retry = undefined
      if (!this.away) this.again(id, entry)
    }, wait) }
  }
}
