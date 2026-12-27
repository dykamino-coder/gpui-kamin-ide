// What the server sends to a chat's client: every frame passes the guards here.
// The rest of a session's input and output is in the files exported below.
import type { WebSocket as WS } from 'ws'
import type { SendOutcome } from './jsonl-replay'
import { deferSessionPublication } from './session-publication'
import { encodeClientFrame, type ServerMessage } from './session-wire'
import { observeSwitchTurn } from './switch-turn'
import { socketWriteCompleted } from '../utils/socket-writes'
export { submitTextToSession } from './session-submit'
export { deliverText } from './session-text-delivery'
export { closeTerminalQueue } from './terminal-queue'
export {
  attachStartupAutoResponder,
  clearInputThrottle,
  resizeSessionTerminal,
  writeInputToSession,
} from './session-console-input'
export { attachOutputDebounce } from './session-output'
export { publishSessionTitle, resendSessionTitle } from './session-title-publication'
// Hard cap on a single connection's outbound buffer. A stalled or slow client
// (dead socket not yet detected, or a genuinely slow link) would otherwise let
// the streaming/JSONL firehose grow ws.bufferedAmount without bound → a server
// OOM that kills EVERY session on the box. Past the cap we DROP the frame:
// streaming self-heals (boundary snapshots + the JSONL watcher re-deliver), and
// dropping one connection's frames is far better than crashing the process.
export const WS_SEND_MAX_BUFFER = 16 * 1024 * 1024 // 16 MB

export function sendToClient(ws: WS, msg: ServerMessage): boolean {
  return trySendToClient(ws, msg) === 'sent'
}

/** Outcome of one guarded send. `oversized` = the frame alone exceeds the
 *  per-connection cap, so waiting for drain can never make it fit — callers
 *  that redeliver must split or replace it instead of retrying. */
export type { SendOutcome } from './jsonl-replay'

const UNCOMPRESSED_TYPES: ReadonlySet<string> = new Set([
  'session:output',
  'streaming:delta',
  'streaming:status',
  'session:activity',
  'session:submission',
])

/** A retrying sender may remember the measured size of a refused frame.
 * Nothing is measured when the socket is already over the limit. */
export function trySendToClient(ws: WS | null, msg: ServerMessage, refused?: (bytes: number) => void): SendOutcome {
  if (ws?.readyState !== 1 /* WS.OPEN */) return 'closed'
  // Checked BEFORE serialising: a congested socket costs no JSON.stringify.
  if ((ws.bufferedAmount ?? 0) > WS_SEND_MAX_BUFFER) return 'backpressured'
  // Written in the client's submission format; an unsendable frame is logged
  // and is never a retry case. PTY/timer callbacks survive it and racing closure.
  const frame = encodeClientFrame(ws, msg)
  if (frame === 'oversized') return frame
  const bytes = Buffer.byteLength(frame, 'utf8')
  if (bytes > WS_SEND_MAX_BUFFER) return 'oversized'
  if ((ws.bufferedAmount ?? 0) + bytes > WS_SEND_MAX_BUFFER) {
    refused?.(bytes)
    return 'backpressured'
  }
  const deferred = deferSessionPublication(msg, bytes, () => {
    // Re-enter the normal guards after rollback; retain an immutable frame.
    trySendToClient(ws, JSON.parse(frame))
  })
  if (deferred) return 'sent'
  try {
    // Live terminal and token-stream frames are frequent and short-lived:
    // compressing them cost the main thread more than any other WS work
    // under load (permessage-deflate). One-shot payloads (transcript entries,
    // snapshots, replays) stay compressed.
    ws.send(frame, { compress: !UNCOMPRESSED_TYPES.has(msg.type as string) }, socketWriteCompleted(ws))
    observeSwitchTurn(msg)
    return 'sent'
  } catch {
    return 'closed'
  }
}

/** Replay/sync high-water mark: bulk history is only sent while the socket's
 *  outbound buffer is below this, leaving the rest of the cap to live traffic. */
export const REPLAY_HIGH_WATER = 4 * 1024 * 1024

export function socketWritable(ws: WS): boolean {
  return ws.readyState === 1 && (ws.bufferedAmount ?? 0) <= REPLAY_HIGH_WATER
}
