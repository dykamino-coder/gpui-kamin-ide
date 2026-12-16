import { normalizeSubmissionFrame } from '@kamin/bridge-submissions'
// Reading one frame of the session socket. A frame that cannot be read and a
// frame whose handling throws are different faults, and neither may vanish:
// the chat would stay on a state the server has already left. Both are
// reported by channel and size only (frames carry conversation content and
// tool data), and the session is restored from the server by reattaching.

/** A server frame as it arrives: a `type` and its fields. Hosts narrow it to their message union. */
export interface ServerFrame {
  type: string
  [field: string]: unknown
}

export type FrameOutcome =
  | { kind: 'ok' }
  | { kind: 'malformed'; bytes: number; error: string }
  | { kind: 'failed'; type: string; bytes: number; error: string }

/** Parse one frame and hand it to `dispatch`. */
export function readFrame<M extends { type: string } = ServerFrame>(
  raw: { toString(): string },
  dispatch: (msg: M) => void,
): FrameOutcome {
  const text = raw.toString()
  let msg: M
  try {
    msg = JSON.parse(text) as M
  } catch (error) {
    return { kind: 'malformed', bytes: text.length, error: error instanceof Error ? error.name : 'Error' }
  }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof (msg as { type?: unknown }).type !== 'string') {
    return { kind: 'malformed', bytes: text.length, error: 'Not a message' }
  }
  try {
    msg = normalizeSubmissionFrame(msg) as M
  } catch {
    return { kind: 'malformed', bytes: text.length, error: 'Invalid submission contract' }
  }
  try {
    dispatch(msg)
    return { kind: 'ok' }
  } catch (error) {
    return { kind: 'failed', type: msg.type, bytes: text.length, error: error instanceof Error ? error.message : String(error) }
  }
}

export function describeLostFrame(outcome: Exclude<FrameOutcome, { kind: 'ok' }>): string {
  return outcome.kind === 'malformed'
    ? `unreadable server frame (${outcome.bytes} chars, ${outcome.error})`
    : `server event ${outcome.type} (${outcome.bytes} chars) failed: ${outcome.error}`
}

/** One reattach per window: a handler that fails on every replay of the same
 *  event must not turn into a reconnect loop. */
export const LOST_FRAME_RESYNC_MS = 60_000

export class LostFrames {
  private lastResync = -Infinity

  shouldResync(now: number): boolean {
    if (now - this.lastResync < LOST_FRAME_RESYNC_MS) return false
    this.lastResync = now
    return true
  }
}
