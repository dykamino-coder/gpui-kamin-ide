/** Freeze the visible source cut while the target accepts it. The source keeps
 * generating: a rejected switch releases its frames in order, without Esc. */
const held = new Map<string, { bytes: number; overflow: boolean; sealed: boolean; frames: Array<() => void> }>()
const LIMIT = 16 * 1024 * 1024
/** Transport receipts answer the client's own request on this socket, not the
 *  chat's history: the host's durable outbox waits for them during a switch too. */
const RECEIPTS: ReadonlySet<unknown> = new Set(['mcp:result-ack'])

export function holdSessionPublication(sessionId: string) {
  if (held.has(sessionId)) throw new Error('A switch is already publishing this session')
  const state = { bytes: 0, overflow: false, sealed: false, frames: [] as Array<() => void> }
  held.set(sessionId, state)
  return {
    check() {
      if (state.overflow)
        throw new Error('The answer grew too large while preparing the target. Please retry the switch.')
    },
    seal() {
      if (state.overflow)
        throw new Error('The answer grew too large while preparing the target. Please retry the switch.')
      // The target has accepted the cut. Frames generated during the bounded
      // interrupt wait are unshown; they cannot invalidate that accepted cut.
      state.sealed = true
    },
    /** The first outcome wins; a later finish (rollback after commit) is inert. */
    finish(committed: boolean) {
      if (held.get(sessionId) === state) held.delete(sessionId)
      const frames = state.frames.splice(0)
      if (!committed) for (const send of frames) send()
    },
  }
}

export function deferSessionPublication(
  frame: { type?: unknown; sessionId?: unknown },
  bytes: number,
  send: () => void,
): 'held' | undefined {
  if (RECEIPTS.has(frame.type)) return
  const sessionId = frame.sessionId
  const state = typeof sessionId === 'string' ? held.get(sessionId) : undefined
  if (!state) return
  if (state.sealed) return 'held'
  if (state.bytes + bytes > LIMIT) {
    state.overflow = true
    held.delete(sessionId as string)
    for (const frame of state.frames.splice(0)) frame()
    return
  }
  state.bytes += bytes
  state.frames.push(send)
  return 'held'
}
