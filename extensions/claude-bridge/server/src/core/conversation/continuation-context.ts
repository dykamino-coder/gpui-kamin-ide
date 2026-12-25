import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { AttachmentReader } from './media'

/** An engine's native session of one conversation. */
export interface NativeSession {
  engine: AgentEngineId
  nativeId: string
  previousNativeIds?: string[]
  settingsDir: string
  model: string | null
}

/** Optional subphases of deliveryMs, accumulated across native batches. */
export interface NativeDeliveryTimings {
  nativePrepareMs?: number
  nativeReadMs?: number
  nativeIndexMs?: number
  /** Wall time through native RPC completion, including any timeout recovery. */
  nativeWriteMs?: number
  nativeDispatchMs?: number
  nativeAckMs?: number
  nativeRecoveryMs?: number
}

export interface ContinuationContext {
  timings?: NativeDeliveryTimings
  readAttachment?: AttachmentReader
  conversationId: string
  /** The unified log the items come from. */
  log: string
  /** Stable owner of attachment sidecars, including the initial native seed. */
  conversationDir?: string
  /** Explicit boundary of unloaded earlier history, never a summary. */
  earlier?: string
  /** Workspace directory for engines whose native store records workspace URIs. */
  cwd?: string
}
