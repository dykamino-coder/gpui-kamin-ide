import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'

export interface HookSummaryItem {
  /** `session-end`: a user SessionEnd hook of the engine that just stopped
   *  did not finish (not run, no receipt, or failed). */
  kind: 'hook' | 'component' | 'session-end'
  /** The hook event; absent for a configuration component. */
  event?: string
  source: string
  reason: string
  /** For `session-end`: the engine whose instance ended. */
  engine?: AgentEngineId
}

export interface SessionNotices {
  engine?: AgentEngineId
  items: Map<string, HookSummaryItem>
  timestamp: string
  /** Single notices: execution failures of hooks Bridge ran itself. */
  single: Map<string, JsonlEntry>
  /** UUIDs stored in the conversation log or delivered on this session. */
  persisted: Set<string>
  delivered: Set<string>
  /** Item keys already stored in the conversation log as a summary. */
  flushed: Set<string>
  /** An engine switch is in progress: the summary waits for the leaving
   *  engine's SessionEnd so the switch gets ONE entry, after its marker. */
  held?: boolean
  /** The conversation (else session) the summary UUID is derived from. */
  scope?: string
}
