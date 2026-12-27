import type { HostFrame } from './protocol.js'

type Binding = { id: string; chatKey?: string; conversationId?: string }

/** Tab projections on the private outbound copy. A transcript, a saved
 * history entry or a renderer pin is not the open tab's resume identity. */
export function tabBindings(frame: HostFrame): Binding[] {
  let rows: unknown
  if (frame.kind === 'event' && Array.isArray(frame.args)) {
    if (frame.channel === 'tab:created') rows = [frame.args[0]]
    if (frame.channel === 'tab:list-changed' || frame.channel === 'workspace:snapshot-start') rows = frame.args[0]
  } else if (frame.kind === 'invoke-reply' && frame.ok) {
    // tab:list returns an array, tab:list-snapshot and view:start wrap it.
    const result = frame.result
    rows = result && typeof result === 'object' && 'tabs' in result ? result.tabs : result
  }
  if (!Array.isArray(rows)) return []
  return rows.filter(row => row && typeof row.id === 'string' && (typeof row.conversationId === 'string' || !!row.chatKey) &&
    typeof row.folderName === 'string' && typeof row.createdAt === 'string')
}

// The full snapshot waits for both writes. Live lists can already show a
// newly created empty tab without its address while membership is saving.
export function publication(state: import('./session-state.js').WorkspaceSessionState,
  latest: () => Promise<boolean> | undefined, refresh: () => void) {
  let masked = false
  let refreshing = false
  const pending = (row: Binding) => state.keys.get(row.id) !== row.chatKey ||
    state.committed.get(row.id) !== row.conversationId
  return {
    get refreshing() { return refreshing },
    saved() {
      if (!masked) return
      masked = false
      refreshing = true
      try { refresh() } finally { refreshing = false }
    },
    async publish(frame: HostFrame) {
      const rows = tabBindings(frame)
      if (!rows.some(pending)) return
      if (!(frame.kind === 'event' && frame.channel === 'workspace:snapshot-start') &&
          rows.every(row => !pending(row) || !row.conversationId && !state.committed.has(row.id))) {
        for (const row of rows) if (pending(row)) delete row.chatKey
        masked = true
        return
      }
      // tab:created may precede the synchronous list observer by one microtask.
      await Promise.resolve()
      await latest()
      for (const row of rows) if (pending(row)) {
        delete row.chatKey
        delete row.conversationId
      }
    },
  }
}
