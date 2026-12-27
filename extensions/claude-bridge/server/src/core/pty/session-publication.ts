import type { ServerMessage } from '@kamin/bridge-contracts/mcp-protocol'
/** Freeze the visible source cut while the target accepts it. The source keeps
 * generating: a rejected switch releases its frames in order, without Esc. */
const held = new Map<string, { bytes: number; overflow: boolean; sealed: boolean; frames: Array<() => void> }>()
const LIMIT = 16 * 1024 * 1024
const CHAT_IDENTITY = ['conversationId', 'cliConversationId', 'continues'] as const

/** What may pass a hold: a receipt. It acknowledges a message the client sent
 *  (an `…-ack` frame naming that message's `requestId`) and carries no chat
 *  identity. It is not the chat's history, so no switch outcome can change it,
 *  and the client's durable outbox waits on it. A rejected submission also
 *  belongs to the sender, even if the switch commits. Every other frame of a held
 *  session waits for the outcome. */
export function passesPublicationHold(frame: Record<string, unknown>): boolean {
  return (
    ((typeof frame.type === 'string' && frame.type.endsWith('-ack') && typeof frame.requestId === 'string') ||
      (frame.type === 'session:submission' &&
        frame.state === 'cancelled' &&
        frame.rejected === true &&
        typeof frame.id === 'string')) &&
    !CHAT_IDENTITY.some((key) => frame[key] !== undefined)
  )
}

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

/** Sessions the server ends because it shuts down. */
const ending = new Set<string>()

/** From here the client keeps the turn state it knows. The stopped CLI still says
 *  it is idle (SessionEnd, its last title, Codex's exit), and a client that heard
 *  that before the socket closed took the cut turn for a finished one and left
 *  the chat asleep. Nothing lifts this: the process is going away. */
export function freezeTurnState(sessionId: string): void {
  ending.add(sessionId)
}

export function deferSessionPublication(message: ServerMessage, bytes: number, send: () => void): 'held' | undefined {
  const frame = message as Readonly<Record<string, unknown>>
  if (passesPublicationHold(frame)) return
  const sessionId = frame.sessionId
  if (frame.type === 'session:activity' && ending.has(sessionId as string)) return 'held'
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
