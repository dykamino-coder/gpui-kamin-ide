import { readClientMessage } from '@kamin/bridge-contracts/client-frame-reader'
// The session socket's submission wire on the server: what the client reads,
// how its frames are read, and what is answered when one is refused.
//
// A refused submission frame is that message's fault, never the session's:
// the client gets a typed refusal for the message (its text back, or the
// action marked rejected) and the session and socket stay. Only a frame that
// is not JSON or not a message closes the socket (the caller does), and the
// reason is logged. Logs name the field and the message id, never values.
import type { ServerMessage } from '@kamin/bridge-contracts/mcp-protocol'
export type { ServerMessage }
import {
  encodeSubmissionFrame,
  peerSubmissionWire,
  readSubmissionFrame,
  SubmissionContractError,
  type SubmissionRefusal,
  type SubmissionWireVersion,
} from '@kamin/bridge-submissions'
import type { WebSocket as WS } from 'ws'
import { warnLog } from '../logging'
import type { ClientToServerMsg } from '../types/ws'
import { sendActionError } from './session-error'

/** The submission format each client socket reads (stated in its start frame). */
const peerWire = new WeakMap<object, SubmissionWireVersion>()

/** Read one client frame. `unparseable`: not JSON or not a message (the caller
 *  closes); null: a refused submission frame, already answered. */
export function readClientFrame(
  ws: WS,
  raw: Buffer | string,
  sessionId: string | null,
  answer: (ws: WS, frame: ServerMessage) => void,
): ClientToServerMsg | null | 'unparseable' {
  const text = typeof raw === 'string' ? raw : raw.toString()
  let read: ReturnType<typeof readSubmissionFrame>
  try {
    const parsed: unknown = JSON.parse(text)
    const envelope = readClientMessage(parsed)
    if (!envelope.ok && envelope.type !== undefined) {
      // A field of the wrong kind: the handler would misread it. Refused by type and field only.
      warnLog('Session WS: refused a client frame that breaks its contract', {
        sessionId,
        type: envelope.type,
        field: envelope.field,
      })
      return null
    }
    read = readSubmissionFrame(parsed)
  } catch (error) {
    warnLog('Session WS: unparseable client frame, closing', {
      sessionId,
      bytes: text.length,
      error: error instanceof SubmissionContractError ? 'not a message' : error instanceof Error ? error.name : 'Error',
    })
    return 'unparseable'
  }
  if (!read.ok) {
    refuse(ws, read.refusal, sessionId, answer)
    return null
  }
  const msg = read.frame as ClientToServerMsg
  if (msg.type === 'session:submitText' && msg.submissionId === '') delete msg.submissionId
  if (msg.type === 'session:create' || msg.type === 'session:resume')
    peerWire.set(ws, peerSubmissionWire(msg.submissionWire))
  return msg
}

function refusalWarning(refusal: SubmissionRefusal): string {
  if (refusal.reason === 'shape') return `Not sent: the message did not match the Bridge protocol (${refusal.field}).`
  const what = refusal.reason === 'version' ? 'message format' : `"${refusal.field}" value`
  return `Not sent: this Bridge server does not support this ${what}. Update Bridge to use it.`
}

function refuse(
  ws: WS,
  refusal: SubmissionRefusal,
  sessionId: string | null,
  answer: (ws: WS, frame: ServerMessage) => void,
): void {
  const { type, id, field, reason } = refusal
  warnLog('Session WS: refused a client submission frame', { sessionId, type, id, field, reason })
  const warning = refusalWarning(refusal)
  const session = sessionId ? { sessionId } : {}
  if (id === undefined || type === 'session:submission') sendActionError(ws, warning)
  else if (type === 'session:submitText')
    answer(ws, {
      type: 'session:submission',
      ...session,
      id,
      ...(refusal.text === undefined ? {} : { text: refusal.text }),
      state: 'cancelled',
      rejected: true,
      cancelable: false,
      warning,
      createdAt: Date.now(),
    })
  else answer(ws, { type: 'session:submission', ...session, id, actionRejected: true, warning })
}

/** A frame written at once, outside the send budget and the switch hold: the
 *  start, error and liveness frames of the binding itself, and transfers whose
 *  caller drains the socket between chunks. False when it was not written.
 *  With written, a write that throws is reported there instead. */
export function sendFrameNow(
  ws: { readyState: number; send(data: string, written?: (error?: Error) => void): void },
  frame: ServerMessage,
  written?: (error?: Error) => void,
): boolean {
  if (ws.readyState !== 1 /* OPEN */) return false
  const json = encodeClientFrame(ws, frame)
  if (json === 'oversized') return false
  if (!written) ws.send(json)
  else {
    try {
      ws.send(json, written)
    } catch (error) {
      written(error instanceof Error ? error : new Error(String(error)))
    }
  }
  return true
}

/** One server frame as the socket's client reads it, or `oversized` when it
 *  can never be sent (callers that redeliver split or replace it). A receipt
 *  with a field that fails is sent without it and the field is logged, so the
 *  client's row still settles; one without an id cannot be sent. */
export function encodeClientFrame(ws: object, frame: ServerMessage): string | 'oversized' {
  const msg = frame as Readonly<Record<string, unknown>>
  try {
    const { json, dropped } = encodeSubmissionFrame(msg, peerWire.get(ws) ?? 1)
    if (dropped.length)
      warnLog('Session WS: sent a receipt without fields that failed its contract', {
        type: msg.type,
        id: msg.id,
        fields: dropped,
      })
    return json
  } catch (error) {
    warnLog('Session WS: a frame could not be sent', {
      type: msg.type,
      id: typeof msg.id === 'string' ? msg.id : undefined,
      ...(error instanceof SubmissionContractError
        ? { field: error.field }
        : { error: error instanceof Error ? error.name : 'Error' }),
    })
    return 'oversized'
  }
}
