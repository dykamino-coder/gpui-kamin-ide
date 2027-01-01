// What a shell gives SessionCore: its views, its notices, its start frame and
// the side effects of a conversation change. The core decides; the host shows.
import type { RetryPlan } from '../transport/link-host.js'
import type { SessionSocket } from '../transport/socket.js'
import type { DeskHost } from './desk.js'

export type IdentityChoice = 'establish' | 'rapid-exit'

/** Callbacks are looked up at each call. */
export interface CoreHost<S extends SessionSocket, M extends { type: string }> {
  /** Diagnostics prefix, never content. */
  readonly label: string
  /** The session endpoint to dial. */
  endpoint(): string
  /** The host's own connect entry (it calls SessionCore.connect); the core's
   *  reconnects go through it. */
  connect?(): void
  /** Closed for good: no connect, no reconnect. */
  disposed(): boolean
  /** The confirmed server session, if any. */
  sessionId(): string | undefined
  /** The session is confirmed. */
  authenticated(): boolean

  // Link events, as the host shows them.
  connecting(): void
  socketError(error: unknown): void
  /** The socket opened: the host sends its start frame (`startFrame` fields are its own). */
  opened(socket: S): void
  /** Send the session start again on the open socket (a new conversation). */
  start(socket: S): void
  /** A frame the core did not consume. */
  dispatch(frame: M): void
  /** Any close of the owned socket, before the core decides what follows. */
  socketClosed(): void
  /** This side closed on purpose. */
  disconnected(): void
  /** The peer or the network closed the socket; a reconnect follows unless held. */
  peerClosed(code: number, reason: string): void
  retrying(plan: RetryPlan): void
  /** The retry is due: false keeps it from dialing (no credentials yet). */
  mayRedial(): boolean
  tick?(): void
  /** The server does not answer on the open socket (true), or is heard again (false). */
  silent?(silent: boolean): void
  /** A close code that every retry would repeat (an invalid token): the notice
   *  that holds the session until an explicit connect, or undefined to retry. */
  terminal?(code: number): string | undefined
  /** A held refusal is shown instead of a retry (`closeCode` when a close caused it). */
  showHeld(error: string, closeCode?: number): void
  /** Resuming keeps failing: shown instead of a retry until the user chooses. */
  showParked(identityHeld: boolean): void
  /** The stored conversation was not found on the server. */
  showNotFound(): void

  /** Ask the user how to leave a failing resume; their answer calls
   *  chooseNewConversation() or retryStoredConversation(). */
  offerChoice(reason: IdentityChoice): void
  /** The resume episode ended (resumed, or the user chose in the tab). */
  closeChoice(): void
  /** The tab leaves its conversation for a new one (the user's choice). */
  leavingConversation(): void
  /** The conversation's local records must stop: not found, a new one started, or another adopted.
   *  `continued`: the same chat under a new identity (its first engine switch), so what the
   *  person picked for it still holds. */
  conversationReset(kind: 'not-found' | 'started-new' | 'changed' | 'continued'): void
  /** An adopted conversation id is the tab's now (persist it, keep its mirror). */
  adopted(id: string): void
  /** A switch committed its new conversation before the separate identity frame. */
  switchedConversation?(id: string, continues?: string): void
  /** A new conversation the tab does not adopt while it holds the stored one. */
  detached(id: string): void

  /** Intentional teardown of the socket (the host owns what ends with it). */
  disconnect(options: { reconnecting?: boolean; endSession?: boolean; linger?: boolean; acknowledged?: boolean }): void
  /** A rebind starts: the host forgets per-socket state (hibernation). */
  rebinding(): void

  /** The desk's view side. */
  desk: Pick<DeskHost, 'emit' | 'keep' | 'resubmit' | 'closed' | 'ready'>
}
