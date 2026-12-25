// What one switch carries between its steps (switch-plan.ts names them).

import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { NativeCapacity } from '../engine/native-capacity'
import type { SwitchMarkerEntry } from './switch-record'
import type { SessionConfig } from '../types/pty'
import type { ContinuationFallback, NativeDeliveryTimings, ConversationContinuation } from './continuation'
import type { ConversationSegment } from './manifest'
import type { StagedLog } from './switched-log'
import type { ConversationRef } from './conversation-ref'

/** The chat the switch leaves: its engine and native session. */
export interface SwitchFrom {
  engine: AgentEngineId
  nativeId: string | null
  settingsDir: string
  model: string | null
  /** The effort the leaving engine runs on: its segment keeps it, so a later
   *  switch back to that engine starts on it again. */
  effort?: string | null
  cwd?: string
  /** First switch only: a snapshot with Bridge-preserved interrupted text.
   * The native pump still starts at nativeEnd in the original file. */
  transcript?: { file: string; nativeEnd: number }
}

/** How the joining engine gets the conversation (diagnostics). */
export interface SwitchContinuation {
  /** `resume`: its own earlier native session; `fresh`: a new one. */
  session: 'resume' | 'fresh'
  /** `native`: the driver wrote it into the session; `block`: hidden block
   *  with the first user turn; `none`: nothing to deliver. */
  delivery: 'native' | 'block' | 'none'
  /** Why the delivery is not native (or the session not resumed). */
  reason?: ContinuationFallback
}

export interface SwitchPlan {
  deliveryTimings?: NativeDeliveryTimings
  ref: ConversationRef
  /** The conversation exists already (a later switch). */
  existing: boolean
  from: SwitchFrom
  segment: ConversationSegment
  label: string
  continuation: SwitchContinuation
  sessionsDir: string
  /** Canonical switch entry delivered to the target and committed to the log. */
  switchMarker?: SwitchMarkerEntry
  /** The log of a chat that becomes a conversation, begun by stageSwitchLog. */
  staged?: StagedLog
}

/** What the switch asks of the joining engine's driver. */
export interface SwitchDriver {
  /** Whether the engine can continue a native session (absent: it can). */
  resume?: 'native' | 'unsupported'
  continuation?: ConversationContinuation
  nativeCapacity?(model: string | null): Promise<NativeCapacity>
  /** Ready a native session before it is resumed; false: it is gone. */
  prepareSegmentResume?(segment: ConversationSegment, config: SessionConfig): Promise<boolean>
}
