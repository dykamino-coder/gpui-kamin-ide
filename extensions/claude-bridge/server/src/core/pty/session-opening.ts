import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'

/** Where an opening session will be, before its engine starts. */
export interface SessionPlacement {
  settingsDir?: string
  sessionId: string
  /** Logical owner of the preview, before the driver adopts its native segment. */
  conversationId?: string
  engine: AgentEngineId
  /** The file the session's watcher tails; null for a chat without history. */
  transcript: string | null
  nativeTranscript?: string | null
  conversation: boolean
  resumeNotFound: boolean
}

/** A caller that shows the chat before its CLI runs (session-ws, a
 *  `configPending` resume): told where the session is as soon as that is known,
 *  and the engine starts only after `ready` settles. */
export interface SessionOpening {
  placed(placement: SessionPlacement): void
  ready(): Promise<void>
}
