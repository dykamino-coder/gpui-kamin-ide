// Which server frames a session takes, in one order for every client (the
// KaminIDE tab and BridgeSession), after SessionCore consumed its own frames
// and before any state changes or a listener hears the frame:
//   1. a frame that would change the session state must carry its fields;
//   2. terminal output only on a confirmed session;
//   3. live stream frames only for the confirmed session they name;
//   4. while the conversation identity is on hold, only the start's answer and errors;
//   5. history stamped with an identity the client has not adopted waits for
//      it (a newer revision) or is dropped (another session or conversation).

/** Live frames of one server session; each names it in `sessionId`. */
export const STREAM_FRAMES: ReadonlySet<string> = new Set([
  'session:activity',
  'streaming:entry',
  'streaming:delta',
  'jsonl:display',
  'streaming:status',
  'session:model-changed',
  'session:codex-collaboration',
  'session:claude-permissions',
])

/** History frames; the server stamps them with its conversation identity. */
export const HISTORY_FRAMES: ReadonlySet<string> = new Set(['jsonl:entries', 'jsonl:status', 'jsonl:subagent-entries'])

type Frame = { type: string; [field: string]: unknown }

export interface AdmissionGate<M extends { type: string }> {
  /** The session is confirmed (`session:created`/`started` arrived on this socket). */
  authenticated: boolean
  /** The confirmed server session, if any. */
  sessionId: string | undefined
  /** The conversation identity is on hold (a resume that must not show another chat). */
  held: boolean
  /** A stream frame belongs to this session; default: it names the confirmed one. */
  bound?(frame: M): boolean
  /** SessionCore.holdsHistory: true when a stamped history frame waits or is dropped. */
  holdsHistory(frame: M): boolean
}

const text = (value: unknown): boolean => typeof value === 'string' && value.length > 0
const optionalText = (value: unknown): boolean => value === undefined || typeof value === 'string'
const revision = (value: unknown): boolean => value === undefined || (Number.isSafeInteger(value) && (value as number) >= 1)

/** The field a state-changing frame lacks or mistypes, or undefined when it is whole. */
export function malformedField(frame: Frame): string | undefined {
  switch (frame.type) {
    case 'session:created':
    case 'session:started':
    case 'session:restarted':
      return text(frame.sessionId) ? undefined : 'sessionId'
    case 'session:conversation-id':
      if (!text(frame.conversationId)) return 'conversationId'
      if (!revision(frame.revision)) return 'revision'
      return optionalText(frame.sessionId) ? undefined : 'sessionId'
    case 'session:exit':
      return optionalText(frame.sessionId) ? undefined : 'sessionId'
    case 'session:error':
      return optionalText(frame.error) ? undefined : 'error'
    case 'session:submission':
      // Capability and known-id rows of the whole queue carry an empty id.
      return typeof frame.id === 'string' ? undefined : 'id'
    case 'mcp:call':
      return text(frame.requestId) ? undefined : 'requestId'
  }
  return undefined
}

export function isStreamFrame(frame: Frame): boolean {
  return STREAM_FRAMES.has(frame.type) || (frame.type === 'codex:auth' && frame.sessionId !== undefined)
}

/** Whether the session takes `frame` now (see the order above). */
export function admits<M extends { type: string }>(frame: M, gate: AdmissionGate<M>): boolean {
  const msg = frame as unknown as Frame
  if (malformedField(msg) !== undefined) return false
  if (!gate.authenticated && (msg.type === 'session:output' || msg.type === 'session:restarted')) return false
  if (isStreamFrame(msg)) {
    const bound = gate.bound ? gate.bound(frame) : gate.authenticated && text(msg.sessionId) && msg.sessionId === gate.sessionId
    if (!bound) return false
  }
  if (gate.held && msg.type !== 'session:created' && msg.type !== 'session:error') return false
  return !(HISTORY_FRAMES.has(msg.type) && gate.holdsHistory(frame))
}
