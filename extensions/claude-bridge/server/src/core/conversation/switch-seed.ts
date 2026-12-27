// An engine joins the conversation for the first time.

import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { forgetDigest } from '../engine/transcript-digest'
import type { SwitchMarkerEntry } from './switch-record'
import { opensToWrite, seedNative, type ContinuationFallback, type ConversationContinuation } from './continuation'
import { nativeTranscriptPath, slugDirOf } from './native-paths'
import { warnLog } from '../logging'
import type { ConversationManifest, ConversationSegment } from './manifest'
import { dropStagedLog, rowsWithSwitches } from './switched-log'
import { activeRows } from './active-history'
import { hasWholeTurn, readDelivery } from './delivery-read'
import { unifiedLogPath } from './conversation-ref'
import type { SwitchContinuation, SwitchPlan, SwitchDriver } from './switch-types'
import { fileSize, withMarker, handoffSource, freshSegment } from './switch-history'

/** The engine joins the conversation for the first time: its driver creates a
 *  native session that holds the whole conversation, which the engine resumes.
 *  Null reason: there is nothing to seed (an empty conversation). */
export async function seedSegment(
  plan: Pick<SwitchPlan, 'ref' | 'from' | 'existing' | 'sessionsDir'>,
  manifest: ConversationManifest | null,
  target: { engine: AgentEngineId; model: string | null },
  driver: SwitchDriver | undefined,
  switchMarker?: SwitchMarkerEntry,
): Promise<{ segment: ConversationSegment; continuation: SwitchContinuation } | { reason?: ContinuationFallback }> {
  const nativeSource = path.join(slugDirOf(plan.from.settingsDir), `${plan.from.nativeId}.jsonl`)
  const source = manifest ? unifiedLogPath(plan.ref) : (plan.from.transcript?.file ?? nativeSource)
  const rows = () => (manifest ? activeRows(source) : rowsWithSwitches(source, 0, Infinity, nativeSource))
  if (opensToWrite(driver?.continuation)) {
    if (!(await hasWholeTurn(rows()))) return {}
    // The joining session starts its native session as for any new chat (its
    // own instructions, tools and settings) and the conversation goes into it
    // before the first turn (deliverOpened, which finds where the whole turns
    // end); the block is ready in case not.
    const segment = await freshSegment(plan, manifest, target, { block: false, switchMarker })
    segment.syncedTo = 0
    segment.inputCapacity = driver?.continuation?.budget?.capacity
    segment.nativeDelivery = { file: source, from: 0 }
    return { segment, continuation: { session: 'fresh', delivery: 'native' } }
  }
  const read = await readDelivery(
    rows(),
    null,
    handoffSource(plan.ref, manifest, plan.from, target.engine),
    driver?.continuation?.budget,
  )
  if (!read.turns) return {}
  const { delivery } = read.prepared
  const settingsDir = path.join(plan.sessionsDir, randomUUID())
  const seededEnd = read.end!
  const outcome = await seedNative(
    driver?.continuation,
    { engine: target.engine, settingsDir, model: target.model },
    withMarker(delivery.items, switchMarker, seededEnd),
    {
      conversationId: plan.ref.id,
      conversationDir: plan.ref.dir,
      log: source,
      ...(plan.from.cwd ? { cwd: plan.from.cwd } : {}),
      ...(delivery.earlier ? { earlier: delivery.earlier } : {}),
    },
  )
  if (outcome.kind === 'fallback') {
    if (outcome.detail)
      warnLog('Conversation: native seed failed, the history goes as a hidden block', {
        id: plan.ref.id,
        engine: target.engine,
        error: outcome.detail,
      })
    return { reason: outcome.reason }
  }
  const file = nativeTranscriptPath({ settingsDir, nativeId: outcome.nativeId })
  return {
    segment: {
      engine: target.engine,
      nativeId: outcome.nativeId,
      settingsDir,
      model: target.model,
      startedAt: new Date().toISOString(),
      // What the driver wrote is the conversation the log holds already.
      pump: { file, pos: file ? fileSize(file) : 0 },
      pendingContext: null,
      contextBytes: 0,
      legacyContext: null,
      inputCapacity: driver?.continuation?.budget?.capacity,
      ...(delivery.earlier
        ? { contextFrom: delivery.items[0]?.offset ?? seededEnd, historyBoundary: delivery.earlier }
        : {}),
      // What the leaving engine writes after this read reaches it later. The
      // first switch read the chat's transcript, which the log starts as a
      // byte copy of: the positions are the log's.
      syncedTo: seededEnd,
    },
    continuation: { session: 'fresh', delivery: 'native' },
  }
}

/** The plan's seeded native session will not run (the start or the commit
 *  failed, or the engine began another session): its driver removes it. */
export async function discardSeeded(
  plan: SwitchPlan,
  continuation: ConversationContinuation | undefined,
): Promise<void> {
  const { segment } = plan
  if (plan.staged) forgetDigest(unifiedLogPath(plan.ref))
  dropStagedLog(plan.staged)
  if (plan.continuation.session !== 'fresh' || plan.continuation.delivery !== 'native' || !segment.nativeId) return
  try {
    await continuation?.discard?.({
      engine: segment.engine,
      nativeId: segment.nativeId,
      settingsDir: segment.settingsDir,
      model: segment.model,
    })
  } catch (err) {
    warnLog('Conversation: unused native session not removed', { id: plan.ref.id, error: String(err) })
  }
}
