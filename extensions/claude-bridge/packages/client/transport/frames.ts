import { peerSubmissionWire, readSubmissionFrame, serializeSubmissionFrame, type SubmissionRequest, type SubmissionWireVersion } from '@kamin/bridge-submissions'
import type { ClientMessage } from '@kamin/bridge-contracts/client-frames'
// Reading one frame of the session socket. A frame that cannot be read and a
// frame whose handling throws are different faults, and neither may vanish:
// the chat would stay on a state the server has already left. Both are
// reported by channel and size only (frames carry conversation content and
// tool data), and the session is restored from the server by reattaching.
// A submission receipt of a newer or faulty server is not such a fault: it is
// read without the fields that fail (or skipped when it names no message),
// counted and reported by field, and the session goes on.

/** A submit before the serializer: the id may still be unset and the original draft rides along (client-only). */
export type SubmitFrame = Omit<SubmissionRequest, 'submissionId' | 'submissionContext'> & {
  submissionId?: string | undefined
  submissionContext?: { original: unknown }
}

/** What a client hands the session socket: a declared frame, or a submit the serializer completes. */
export type OutgoingFrame = ClientMessage | SubmitFrame

/** A frame serialized by `encodeFrame` and written later (retained MCP results). */
export type EncodedFrame = string & { readonly encodedFrame: true }

/** The socket side a writer needs. */
export interface FrameSocket {
  send(data: string): void
}

/** One frame as the server reads it: submissions validated and written in the peer's format. */
export function encodeFrame(frame: OutgoingFrame, peer: SubmissionWireVersion = 1): EncodedFrame {
  return serializeSubmissionFrame(frame, peer) as EncodedFrame
}

/** Write one frame on a socket the caller holds; throws when the socket or the contract refuses it. */
export function writeFrame(socket: FrameSocket, frame: OutgoingFrame | EncodedFrame, peer: SubmissionWireVersion = 1): void {
  socket.send(typeof frame === 'string' ? frame : encodeFrame(frame, peer))
}

/** A server frame as it arrives: a `type` and its fields. Hosts narrow it to their message union. */
export interface ServerFrame {
  type: string
  [field: string]: unknown
}

export type FrameOutcome =
  | { kind: 'ok'; type?: string; dropped?: string[] }
  | { kind: 'skipped'; type: string; bytes: number; field: string }
  | { kind: 'malformed'; bytes: number; error: string }
  | { kind: 'failed'; type: string; bytes: number; error: string }

/** One frame read by a side reader (the close wait, the question relay): undefined when it is not a message. */
export function parseFrame(raw: { toString(): string }): ServerFrame | undefined {
  let frame: ServerFrame | undefined
  readFrame(raw, (msg) => (frame = msg))
  return frame
}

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
  const read = readSubmissionFrame(msg)
  if (!read.ok) return { kind: 'skipped', type: msg.type, bytes: text.length, field: read.refusal.field }
  msg = read.frame as M
  try {
    dispatch(msg)
    return read.dropped.length ? { kind: 'ok', type: msg.type, dropped: read.dropped } : { kind: 'ok' }
  } catch (error) {
    return { kind: 'failed', type: msg.type, bytes: text.length, error: error instanceof Error ? error.message : String(error) }
  }
}

/** The submission format the server reads, as its session start states it
 *  (`session:created`/`session:started`); other frames leave `current`. */
export function statedSubmissionWire(msg: { type: string }, current: SubmissionWireVersion): SubmissionWireVersion {
  if (msg.type !== 'session:created' && msg.type !== 'session:started') return current
  return peerSubmissionWire((msg as { submissionWire?: unknown }).submissionWire)
}

export function describeLostFrame(outcome: Extract<FrameOutcome, { kind: 'malformed' | 'failed' }>): string {
  return outcome.kind === 'malformed'
    ? `unreadable server frame (${outcome.bytes} chars, ${outcome.error})`
    : `server event ${outcome.type} (${outcome.bytes} chars) failed: ${outcome.error}`
}

/** Receipts read in part or skipped: counted, each field reported once per
 *  link. True for every outcome that needs no resync (`ok`, `skipped`). */
export class DegradedFrames {
  count = 0
  private readonly reported = new Set<string>()

  settle(outcome: FrameOutcome, label: string): outcome is Extract<FrameOutcome, { kind: 'ok' | 'skipped' }> {
    if (outcome.kind !== 'ok' && outcome.kind !== 'skipped') return false
    const fields = outcome.kind === 'skipped' ? [outcome.field] : outcome.dropped
    if (!fields) return true
    this.count += 1
    const key = `${outcome.kind}:${outcome.type}:${fields.join(',')}`
    if (this.reported.has(key)) return true
    this.reported.add(key)
    const what = outcome.kind === 'skipped' ? 'skipped server event' : 'read server event without'
    console.warn(`[Bridge] ${label}: ${what} ${outcome.type} field(s) ${fields.join(', ')} (newer or faulty server)`)
    return true
  }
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
