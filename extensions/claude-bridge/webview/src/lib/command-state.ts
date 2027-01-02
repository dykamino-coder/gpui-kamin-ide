// Reading live state for the command API, and the one distinction that matters:
// "the turn ended" is NOT "the view settled".
//
// A compaction ends the turn, then clears the store and re-replays — for a
// second or two afterwards the entry count and the segment strip are mid-
// rebuild. A driver that stops at `!working` reads that gap and concludes the
// feature is broken (it did, once, and the report was wrong). `settling` names
// the gap so nothing has to infer it.
//
// The shape + the pure helpers live in `command-model.ts`; only this file
// touches signals.
import { activeTabId, tabs } from '../signals/tabs'
import { boundTabId } from '../signals/session-binding'
import { mcpLoading, tabPromptReady } from '../signals/connection'
import { tabActivity } from '../signals/ui'
import { replayProgressByTab } from '../signals/replay-progress'
import { tabJsonlLive } from '../signals/agents'
import { agentReplays } from '../signals/agent-replay'
import { getJsonlEntries, archivedViewTs, tabOwesHistory } from '../signals/jsonl'
import { compactSegments, activeSegmentIdx } from '../signals/compact-segments'
import { localQueue } from '../signals/queue'
import { submissions } from '../signals/submissions'
import { compactingTabs } from '../signals/compaction'
import { submissionInFlight } from './turn-busy'
import { busyOf, waitingCount, type BridgeState } from './command-model'

export function snapshot(): BridgeState {
  const id = activeTabId.value
  const replayPct = id ? (replayProgressByTab.value.get(id) ?? null) : null
  const working = id ? (tabActivity.value.get(id)?.isWorking ?? false) : false
  const tab = id ? tabs.value.find(t => t.id === id) : undefined
  // A reconnect can leave the previous process's ready flag in the cache.
  const promptReady = !!id && tab?.status === 'connected' && !tab.resumeNotFound && tabPromptReady.value.get(id) === true
  const toolsLoading = mcpLoading.value !== false
  const settling = id === null || boundTabId.value !== id || replayPct !== null || toolsLoading ||
    // A local replay can publish batches without any byte progress events.
    agentReplays.open(id) || (!tabJsonlLive.value.has(id) && tabOwesHistory(id))
  // The compaction state is its own signal: the turn spinner is off while the
  // CLI compacts, so `working` alone read a compacting chat as idle.
  const compacting = id ? compactingTabs.value.has(id) : false
  const held = id ? submissions.value.get(id) : undefined
  const queued = id ? waitingCount(localQueue.value.get(id) ?? [], held ?? []) : 0
  return {
    activeTabId: id,
    connectionStatus: tab?.status ?? null,
    resumeNotFound: tab?.resumeNotFound === true && tab.status === 'error',
    refusal: tab?.refusal,
    transportFailure: tab?.transportFailure,
    retryAttempt: tab?.retryAttempt,
    nextRetryAt: tab?.nextRetryAt,
    boundTabId: boundTabId.value,
    mcpLoading: toolsLoading,
    promptReady,
    working,
    replayPct,
    entryCount: id ? getJsonlEntries(id).length : 0,
    segmentCount: compactSegments.value.length,
    activeSegment: activeSegmentIdx.value,
    archived: id ? archivedViewTs(id) !== undefined : false,
    settling,
    compacting,
    busy: queued > 0 || busyOf({ settling, working, compacting, promptReady }) || submissionInFlight(held),
    queued,
  }
}
