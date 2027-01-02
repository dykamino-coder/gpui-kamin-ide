import { capabilitiesOf } from '@kamin/bridge-contracts/engine-capabilities'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { LEGACY_AGENT_ENGINE } from '../engine/engines'
import { noticeFailedHooks } from '../hooks/failed-hook-notice'
import { debugLog } from '../logging'
import type { PtySession } from '../types/pty'
import { notePlanTranscript } from './plan-transcript'
import { noteScheduledWakeups } from './scheduled-wakeup'

/** What Bridge learns from records an engine has just written; history shown again is not among them. */
export function noteLiveRecords(session: PtySession, engine: AgentEngineId | undefined, entries: JsonlEntry[]): void {
  noteScheduledWakeups(session, entries)
  if (capabilitiesOf(engine)?.planDecisionsInTranscript === true) notePlanTranscript(session, entries)
  noticeFailedHooks(session, entries)
  for (const entry of entries) {
    const { isApiErrorMessage, error } = entry as { isApiErrorMessage?: unknown; error?: unknown }
    if (isApiErrorMessage === true && typeof error === 'string') requestFailed(engine, error)
  }
}

// Loaded as needed: a driver's own modules read live records too.
function requestFailed(engine: AgentEngineId | undefined, error: string): void {
  void import('./engine-drivers')
    .then(({ engineDriver }) => engineDriver(engine ?? LEGACY_AGENT_ENGINE).requestFailed?.(error))
    .catch((cause: unknown) => debugLog('a failed request was not looked at', { error: String(cause) }))
}
