import type { HostFrame } from './protocol.js'

type Binding = { id: string; conversationId?: string }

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
  return rows.filter(row => row && typeof row.id === 'string' && typeof row.conversationId === 'string' &&
    typeof row.folderName === 'string' && typeof row.createdAt === 'string')
}
