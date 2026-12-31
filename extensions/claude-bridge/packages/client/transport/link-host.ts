// The owner's side of a SessionLink: what a state means for the user
// (refusals, identity, views) stays with the owner, which the link calls here.
import type { ServerFrame } from './frames.js'
import type { SessionSocket } from './socket.js'

export interface RetryPlan {
  delay: number
  /** 1-based number of the attempt this retry will be. */
  attempt: number
  /** Epoch ms the retry is due. */
  at: number
}

/** Callbacks are looked up at each call. */
export interface LinkHost<S extends SessionSocket, M extends { type: string } = ServerFrame> {
  /** Diagnostics prefix, never content (e.g. "tab 3"). */
  readonly label: string
  /** A connection attempt starts. */
  connecting(): void
  /** The socket could not be created at all; a retry is scheduled next. */
  unreachable(error: unknown): void
  /** The socket opened: send the session start from here. */
  opened(socket: S): void
  /** One parsed server frame. A throw marks the frame lost. */
  dispatch(frame: M): void
  /** The transport reported an error; its close follows. */
  failed(error: unknown): void
  /** The owned socket closed; `intentional` when this side disconnected on purpose. */
  closed(code: number, reason: string, intentional: boolean): void
  /** Whether the session is confirmed (the establish watchdog stands down). */
  established(): boolean
  /** Before a retry is scheduled: true holds it (a refusal that would repeat). */
  holds(): boolean
  retrying(plan: RetryPlan): void
  /** The retry is due. */
  redial(): void
  /** The session was not confirmed in time; the socket is terminated after. */
  establishTimedOut?(failures: number): void
  /** The server of the open socket does not answer (true), or is heard again (false). */
  silent?(silent: boolean): void
  /** Each liveness tick of an open socket. */
  tick?(): void
}
