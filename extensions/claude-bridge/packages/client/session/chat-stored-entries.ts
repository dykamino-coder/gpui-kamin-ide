/** Which transcript rows the chat keeps. Shared by the host replay tail and
 *  the webview store so that they agree on what a "row" of chat history is.
 *
 *  `user` / `assistant` / `system` / `attachment` are what the chat renders.
 *  `mode` / `permission-mode` feed the permissions dropdown and
 *  `queue-operation` reconstructs the pending queue. They render nothing, but
 *  they are read.
 *
 *  Everything else (`cost-state`, `atis-latch`, `tools-used`, `api-request*`,
 *  titles, snapshots, …) is bookkeeping that the chat never reads. An allowlist,
 *  because a denylist only knows the types that existed when it was written:
 *  newer rows got through, took window slots and replay-tail slots, and a
 *  bookkeeping-heavy transcript tail left the chat with nothing to show. */

export const CHAT_STORED_ENTRY_TYPES: ReadonlySet<string> = new Set([
  'user', 'assistant', 'system', 'attachment',
  'mode', 'permission-mode', 'queue-operation',
])

export function isChatStoredEntry(entry: { type?: unknown } | null | undefined): boolean {
  return typeof entry?.type === 'string' && CHAT_STORED_ENTRY_TYPES.has(entry.type)
}
