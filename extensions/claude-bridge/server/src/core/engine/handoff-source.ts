import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { SwitchMarkerEntry } from '../conversation/switch-record'

export interface LegacyContextReceipt {
  engine: AgentEngineId
  nativeId: string
  uuid: string
  bytes: number
  sha256: string
}

export interface HandoffSource {
  messageFileRoots?: readonly string[]
  /** Proven unsigned service inserts from pre-signature Bridge versions. */
  legacyContexts?: readonly LegacyContextReceipt[]
  conversationId: string
  /** Engine of the segment the conversation comes from. */
  engine: AgentEngineId
  model: string | null
  /** Every engine that took part so far. */
  engines?: AgentEngineId[]
  /** The engine that joins: the note names the tools as it calls them. */
  target: AgentEngineId
  /** The joining engine continues its own native session, which holds the
   *  conversation up to where it left: the block is what happened since. */
  delta?: boolean
  /** The block is not sent with a user turn: it stands in the native session
   *  for the older part of what is written into it natively after it. */
  earlier?: boolean
  /** Current switch record to append at the end of the handoff when not yet committed. */
  switchMarker?: SwitchMarkerEntry
}

export interface Handoff {
  /** Hidden block for the joining engine's first user turn. */
  text: string
  turns: number
  /** Older turns were reduced to the list of the user's requests. */
  shortened: boolean
}
