import { signal } from '@preact/signals'

/** A native draft whose save or restore failed, per tab — shown by the composer
 *  (Retry writes it again). Cleared by the next successful save. */
export interface DraftSaveFailure { kind: 'save' | 'read'; reason: string }
export const draftSaveFailures = signal<ReadonlyMap<string, DraftSaveFailure>>(new Map())
export function noteFailure(tabId: string, failure: DraftSaveFailure | null): void {
  const current = draftSaveFailures.peek()
  if (!failure && !current.has(tabId)) return
  const next = new Map(current)
  if (failure) next.set(tabId, failure)
  else next.delete(tabId)
  draftSaveFailures.value = next
}