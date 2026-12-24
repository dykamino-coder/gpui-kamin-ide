// The dashboard's two sockets, declared once: the feed (/ws) and a console
// (/terminal). Both ends write a frame only through these encoders and read
// one only through these readers, so a frame either side does not declare
// neither compiles nor reaches a handler.
import { WIRE, readWireAnswer, type WireRefusal } from './wire-versions.js'

/** Events of the server's bus the feed forwards, numbered (`seq`). */
export type DashboardEventType =
  | 'health:updated'
  | 'account:updated'
  | 'codex:account-updated'
  | 'claude:account-updated'
  | 'antigravity:account-updated'
  | 'terminal:sessions'
  | 'usage:updated'
  | 'session:created'
  | 'session:destroyed'
  | 'session:updated'
  | 'session:tree-updated'
  | 'session:reaped'
  | 'mcp:call'
  | 'request:start'
  | 'request:complete'
  | 'request:error'
  | 'elicitation:pending'
  | 'elicitation:resolved'

/** One command's reply on the feed: it names its session and command. */
export interface DashboardCommandReply {
  sessionId: string
  id: string
  ok?: boolean
  outcome?: 'requested' | 'not_found'
  output?: string
  error?: string
}

/** What the server sends on the feed. */
export type DashboardServerFrame =
  /** `wire`: the server's dashboard wire (absent from a 1.0.182 server: 1). */
  | { type: 'init'; seq: number; data: Record<string, unknown>; timestamp: number; wire?: number }
  /** The server cannot read this dashboard's wire; it closes the feed next. */
  | { type: 'wire-refused'; refusal: WireRefusal; timestamp: number }
  | { type: DashboardEventType; seq: number; data: unknown; timestamp: number }
  | { type: 'commands:snapshots'; data: unknown[]; timestamp: number }
  | { type: 'commands:stop-result' | 'commands:output'; data: DashboardCommandReply; timestamp: number }

/** What a dashboard sends on the feed. */
export type DashboardClientFrame =
  | { type: 'dashboard:resync' }
  /** `null`: a dashboard without a session token (sign-in off). */
  | { type: 'commands:subscribe'; token?: string | null; wire?: number }
  | { type: 'commands:stop' | 'commands:output'; sessionId?: string; id: string; token?: string }

/** What a dashboard console sends: keys (`user`: typed or pasted, not xterm's own replies), its size, a repaint request, how much it drew. */
export type TerminalClientFrame =
  | { type: 'input'; data: string; user?: true }
  /** The first one names the console's wire (absent: 1). */
  | { type: 'resize'; cols: number; rows: number; wire?: number }
  | { type: 'refresh' }
  | { type: 'drawn'; total: number }

/** What the server sends a dashboard console. */
export type TerminalServerFrame =
  | { type: 'output'; data: string }
  | { type: 'notice'; data: string }
  /** `refusal`: the server cannot read the console's wire (every console shows `data`). */
  | { type: 'error'; data: string; refusal?: WireRefusal }
  | { type: 'exit'; code: number }
  /** The console wire both speak, answering a console that named its own. */
  | { type: 'wire'; wire: number }

declare const encoded: unique symbol
/** A declared frame, serialized once (the feed fans one text out to every tab). */
export type EncodedFrame<F> = string & { readonly [encoded]: F }

export function encodeDashboardFrame(frame: DashboardServerFrame): EncodedFrame<DashboardServerFrame> {
  return JSON.stringify(frame) as EncodedFrame<DashboardServerFrame>
}

/** The part of a socket a frame is written to (ws on the server, WebSocket in a page). */
export interface FrameSocket {
  send(data: string, callback?: (error?: Error) => void): void
}

/** The one writer of each dashboard socket's frames. */
export function sendDashboardFrame(socket: FrameSocket, frame: DashboardClientFrame): void {
  socket.send(JSON.stringify(frame))
}
export function sendTerminalFrame(socket: FrameSocket, frame: TerminalClientFrame | TerminalServerFrame, done?: (error?: Error) => void): void {
  if (done) socket.send(JSON.stringify(frame), done)
  else socket.send(JSON.stringify(frame))
}
/** An encoded feed frame to one tab; `done` hears when the transport took it. */
export function sendEncodedFrame<F>(socket: FrameSocket, frame: EncodedFrame<F>, done?: (error?: Error) => void): void {
  if (done) socket.send(frame, done)
  else socket.send(frame)
}

type Fields = Record<string, unknown>
function parse(raw: unknown): Fields | null {
  try {
    const value: unknown = JSON.parse(typeof raw === 'string' ? raw : String(raw))
    return value && typeof value === 'object' && !Array.isArray(value) && typeof (value as Fields).type === 'string'
      ? (value as Fields)
      : null
  } catch {
    return null
  }
}
const optionalText = (value: unknown) => value === undefined || typeof value === 'string'
const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value)

/** A feed frame from a dashboard, or null when it is not one this socket declares. */
export function readDashboardClientFrame(raw: unknown): DashboardClientFrame | null {
  const f = parse(raw)
  if (!f) return null
  switch (f.type) {
    case 'dashboard:resync':
      return { type: 'dashboard:resync' }
    case 'commands:subscribe':
      return f.token === null || optionalText(f.token) ? (f as DashboardClientFrame) : null
    case 'commands:stop':
    case 'commands:output':
      return typeof f.id === 'string' && optionalText(f.sessionId) && optionalText(f.token) ? (f as DashboardClientFrame) : null
    default:
      return null
  }
}

/** A feed frame from the server, or null when its stamp or number is not a number. */
export function readDashboardServerFrame(raw: unknown): DashboardServerFrame | null {
  const f = parse(raw)
  if (!(f && (f.timestamp === undefined || count(f.timestamp)) && (f.seq === undefined || count(f.seq)))) return null
  // A snapshot of a feed wire this dashboard does not speak reads as the refusal.
  const agreed = f.type === 'init' ? readWireAnswer('dashboard', f.wire) : null
  return agreed && !agreed.ok ? { type: 'wire-refused', refusal: agreed.refusal, timestamp: Number(f.timestamp ?? 0) } : (f as DashboardServerFrame)
}

/** A console's first frame: its size, naming the console's wire. */
export function terminalResize(cols: number, rows: number): TerminalClientFrame {
  return { type: 'resize', cols, rows, wire: WIRE.console }
}

/** A console frame from a dashboard, or null. */
export function readTerminalClientFrame(raw: unknown): TerminalClientFrame | null {
  const f = parse(raw)
  if (!f) return null
  switch (f.type) {
    case 'input':
      return typeof f.data === 'string' && (f.user === undefined || f.user === true) ? (f as TerminalClientFrame) : null
    case 'resize':
      return count(f.cols) && count(f.rows) ? (f as TerminalClientFrame) : null
    case 'refresh':
      return { type: 'refresh' }
    case 'drawn':
      return count(f.total) ? (f as TerminalClientFrame) : null
    default:
      return null
  }
}

/** A console frame from the server, or null. */
export function readTerminalServerFrame(raw: unknown): TerminalServerFrame | null {
  const f = parse(raw)
  if (!f) return null
  switch (f.type) {
    case 'output':
    case 'notice':
    case 'error':
      return typeof f.data === 'string' ? (f as TerminalServerFrame) : null
    case 'exit':
      return count(f.code) ? (f as TerminalServerFrame) : null
    case 'wire': {
      // A console wire this console does not speak reads as the typed refusal.
      const agreed = readWireAnswer('console', f.wire)
      return agreed.ok ? (f as TerminalServerFrame) : { type: 'error', data: agreed.refusal.message, refusal: agreed.refusal }
    }
    default:
      return null
  }
}
