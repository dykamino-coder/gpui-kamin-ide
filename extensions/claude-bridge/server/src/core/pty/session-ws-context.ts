import type { WebSocket as WS } from 'ws'
import type { DestroyReason } from '../logging/lifecycle'
import type { PtySession } from '../types/pty'
import type { ClientToServerMsg } from '../types/ws'
import type { OpeningAgentPreview } from './opening-agent-preview'
import type { SleepingChat } from './session-wake'
import type { Asleep } from './session-ws-sleep-state'
import type { TranscriptSource } from './transcript-reader'
import type { ConfigMailbox } from './session-ws-opening'
import type { LiveAttach } from './session-ws-live'
import type { sendSessionError } from './session-error'
export type SocketMessage<K extends ClientToServerMsg['type']> = Extract<ClientToServerMsg, { type: K }>
export type SocketStartup = ReturnType<typeof import('./session-startup').startupScope> & {
  reason?: 'disconnected' | 'ended' | 'replaced'
  destroyReason?: DestroyReason
  /** The session this start had begun, once another engine's pick stops it. */
  stopping?: Promise<void>
}
export interface OpeningChat {
  chat: SleepingChat
  userName: string
  gate: Promise<unknown>
}
/** Mutable binding fields stay live across awaits and concurrent messages. */
export interface SocketContext {
  ws: WS
  authenticatedSessionId: string | null
  authenticatedUser: string | null
  authenticatedTokenId: string | null
  socketGone: boolean
  engineSwitch: Promise<unknown> | null
  /** The gate of a start whose engine takes no message yet (a wake, a first start): a pick of another
   *  engine stops that start instead of waiting for it. */
  readonly startGate: Promise<unknown> | null
  /** A chat shown before its first start: what is left of it if that start is stopped. */
  opening: OpeningChat | null
  readonly asleep: Asleep | null
  cliPending: string | null
  startLost: string | null
  restartLost: string | null
  startup: SocketStartup | undefined
  openingAgent: OpeningAgentPreview
  configMailbox: ConfigMailbox
  heldForStart: Map<string, string>
  returnHeldForStart(warning: string): void
  liveAttach: Omit<LiveAttach, 'live' | 'tokenId' | 'msg'>
  /** The transcript a starting chat was shown from, until its engine takes input. */
  openingTranscript: TranscriptSource | undefined
  /** Where the chat is read from without its session: it sleeps, or its engine still starts. */
  readonly storedTranscript: TranscriptSource | undefined
  /** Leaves the chat asleep without a session; `show` sends what the client sees of it. */
  fallAsleep(session: SleepingChat, show: () => void): void
  wake(): Promise<boolean>
  /** The sleeping chat goes on in the session another client runs. */
  join(live: PtySession): void
  /** The sleeping chat has moved to a session of its own. */
  leaveSleep(): void
  /** Tells the client that the chat sleeps, if it does. */
  showAsleep(): void
  beginStartup(reason: DestroyReason): SocketStartup
  cancelStartup(reason: SocketStartup['reason']): void
  ownsStartup(operation: SocketStartup): boolean
  releaseLateSession(session: PtySession, operation: SocketStartup): void
  retireBinding(reason: DestroyReason): void
  sendError: typeof sendSessionError
  sessionWsMap: Map<string, WS>
  tokenWsMap: Map<string, Set<WS>>
  resumeLocks: Map<string, Promise<void>>
  SEGMENT_RESPONSE_MAX_BYTES: number
}
