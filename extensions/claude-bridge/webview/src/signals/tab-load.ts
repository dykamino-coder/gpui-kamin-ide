import type { EarlierPrompts, JsonlStatus } from '@kamin/bridge-client/transcript'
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

// Only read on the first ArrowUp. Same lifetime as this replay's rows.
export const earlierPrompts = new Map<string, EarlierPrompts>()

/** The host has a finished history in hand. Its partial frames belong in
 * the normal store, but are not yet a screen the reader can use. */
export const openingTabs = signal<ReadonlySet<string>>(new Set())

export function openingTab(tab: string, waiting: boolean): void {
  if (openingTabs.peek().has(tab) === waiting) return
  const next = new Set(openingTabs.peek())
  if (waiting) next.add(tab)
  else next.delete(tab)
  openingTabs.value = next
}

/** Chats whose history this page has asked for, and has nothing of. A row of the running
 *  turn that comes before the answer is not the chat. */
export const askedHistories = signal<ReadonlySet<string>>(new Set())

export function askedHistory(tab: string, waiting: boolean): void {
  if (askedHistories.peek().has(tab) === waiting) return
  const next = new Set(askedHistories.peek())
  if (waiting) next.add(tab)
  else next.delete(tab)
  askedHistories.value = next
}

/** Where the copy on this computer ends, for a chat whose server sends only
 *  what follows: alone those rows are not the chat. */
export const copyEnds = signal<ReadonlyMap<string, number>>(new Map())

export function setCopyEnd(tab: string, end?: number): void {
  if (copyEnds.peek().get(tab) === end) return
  const next = new Map(copyEnds.peek())
  if (end === undefined) next.delete(tab)
  else next.set(tab, end)
  copyEnds.value = next
}

/** The rows of the copy are still being read for this page. */
export function copyComes(tab: string, rows: readonly { _pos?: number | undefined }[]): boolean {
  const end = copyEnds.value.get(tab)
  return end !== undefined && !rows.some((row) => row._pos !== undefined && row._pos < end)
}

/** Old-server fallback. A checked prefix can be skipped in the usage
 * calculation until a replay, eviction, or the loss of another page. */
export const noUsageBefore = signal<ReadonlyMap<string, number>>(new Map())

export function setUsageStart(tab: string, pos?: number): void {
  if (noUsageBefore.peek().get(tab) === pos) return
  const next = new Map(noUsageBefore.peek())
  if (pos === undefined) next.delete(tab)
  else next.set(tab, pos)
  noUsageBefore.value = next
}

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

type HistoryPartial = NonNullable<JsonlStatus['historyPartial']>

/** Chats that show the copy on this computer while the server may hold more. */
export const partialHistories = signal<ReadonlyMap<string, HistoryPartial>>(new Map())

export function setPartialHistory(tabId: string, partial?: HistoryPartial | undefined): void {
  if (partialHistories.peek().get(tabId) === partial) return
  const next = new Map(partialHistories.peek())
  if (partial) next.set(tabId, partial)
  else next.delete(tabId)
  partialHistories.value = next
}

/** A disconnected chat is read without connecting it; that did not work. */
export const UNREAD_HISTORY_REASON = 'The Bridge server did not send the history of this chat.'
export const UNKNOWN_TAB_REASON = 'KaminADE no longer holds this chat, so its history cannot be loaded.'
export const STALLED_REASON = 'The history of this chat did not load.'
/** Not a failure: the history is on the Bridge server and this chat is
 *  offline until it connects. The action connects it. */
export const OFFLINE_HISTORY_REASON = 'This chat’s history is on the Bridge server. It loads when the chat connects.'
