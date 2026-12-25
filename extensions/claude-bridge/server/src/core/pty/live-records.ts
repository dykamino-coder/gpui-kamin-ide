import { capabilitiesOf } from '@kamin/bridge-contracts/engine-capabilities'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { noticeFailedHooks } from '../hooks/failed-hook-notice'
import type { PtySession } from '../types/pty'
import { notePlanTranscript } from './plan-transcript'
import { noteScheduledWakeups } from './scheduled-wakeup'

/** What Bridge learns from records an engine has just written; history shown again is not among them. */
export function noteLiveRecords(session: PtySession, engine: AgentEngineId | undefined, entries: JsonlEntry[]): void {
  noteScheduledWakeups(session, entries)
  if (capabilitiesOf(engine)?.planDecisionsInTranscript === true) notePlanTranscript(session, entries)
  noticeFailedHooks(session, entries)
}
