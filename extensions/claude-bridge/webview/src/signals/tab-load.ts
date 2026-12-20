// Why a tab's history could not be loaded, keyed by tab id.
//
// Switching to a tab ends in one of three visible states: loading, content, or
// this failure with a retry. Before, a host that did not know the tab answered
// "replay complete" and a replay that never finished timed out silently; both
// painted the empty "Session Log" placeholder, indistinguishable from a real
// empty conversation.
import { signal } from '@preact/signals'

/** An empty background replay can finish before activation. The confirmation
 * belongs to that transcript only, and ends on eviction or tab close. */
export const completedReplays = new Set<string>()

export const tabLoadFailures = signal<ReadonlyMap<string, string>>(new Map())

export function failTabLoad(tabId: string, reason: string): void {
  if (tabLoadFailures.value.get(tabId) === reason) return
  const next = new Map(tabLoadFailures.value)
  next.set(tabId, reason)
  tabLoadFailures.value = next
}

export function clearTabLoad(tabId: string): void {
  if (!tabLoadFailures.value.has(tabId)) return
  const next = new Map(tabLoadFailures.value)
  next.delete(tabId)
  tabLoadFailures.value = next
}

export const UNKNOWN_TAB_REASON = 'KaminIDE no longer holds this chat, so its history cannot be loaded.'
export const STALLED_REASON = 'The history of this chat did not load.'
/** Not a failure: the history is on the Bridge server and this chat is
 *  offline until it connects. The action connects it. */
export const OFFLINE_HISTORY_REASON = 'This chat’s history is on the Bridge server. It loads when the chat connects.'
