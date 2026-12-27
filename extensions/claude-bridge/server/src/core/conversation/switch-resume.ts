// An engine that ran here before continues its own native session.

import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { readHandoff } from '../engine/handoff'
import type { HandoffSource } from '../engine/handoff-source'
import type { SwitchMarkerEntry } from './switch-record'
import {
  opensToWrite,
  syncNative,
  type ContinuationFallback,
  type ConversationContinuation,
  type NativeSession,
} from './continuation'
import { heldBy, nativeDeltaRows, needsNewContext, syncedEnd } from './native-segments'
import { prepareDelivery, prepareSegmentDelivery } from './prepare-delivery'
import { hasTurns } from './turn-entries'
import { nativeSerialized, serialized } from './write-queue'
import { wholeTurns } from './whole-turns'
import { nativeTranscriptPath } from './native-paths'
import { warnLog } from '../logging'
import { loadManifest, saveManifest, type ConversationManifest, type ConversationSegment } from './manifest'
import { lineCountBefore, wholeLinesEnd } from './log-read'
import { allRows } from './log-rows'
import { activeRows } from './active-history'
import { hasWholeTurn } from './delivery-read'
import { unifiedLogPath } from './conversation-ref'
import type { SwitchFrom, SwitchContinuation, SwitchPlan, SwitchDriver } from './switch-types'
import { fileSize, handoffSource, freshSegment } from './switch-history'

/** The joining engine's own native session continues: it gets only what
 *  happened since it holds the conversation. */
export async function resumeSegment(
  manifest: ConversationManifest,
  index: number,
  from: SwitchFrom,
  target: { engine: AgentEngineId; model: string | null },
  driver: SwitchDriver | undefined,
  switchMarker?: SwitchMarkerEntry,
): Promise<{ segment: ConversationSegment; continuation: SwitchContinuation } | { reason: ContinuationFallback }> {
  const prior = manifest.segments[index]!
  const native = {
    engine: prior.engine,
    nativeId: prior.nativeId!,
    previousNativeIds: prior.previousNativeIds,
    settingsDir: prior.settingsDir,
    model: prior.model,
  }
  // The conversation's queue (the background sync of its sessions), then the
  // session's own: readying its file for resume rewrites its tail, so no write
  // into it may run meanwhile.
  return serialized(manifest.id, () =>
    nativeSerialized(native, async () => {
      const file = unifiedLogPath(manifest)
      if (await needsNewContext(file, prior, syncedEnd(manifest, index, wholeLinesEnd(file))))
        return { reason: 'native_session_gone' as const }
      if (driver?.prepareSegmentResume && !(await driver.prepareSegmentResume({ ...prior }, {})))
        return { reason: 'native_session_gone' as const }
      return resumeHeld(manifest, index, native, from, target, driver, switchMarker)
    }),
  )
}

async function resumeHeld(
  manifest: ConversationManifest,
  index: number,
  native: NativeSession,
  from: SwitchFrom,
  target: { engine: AgentEngineId; model: string | null },
  driver: SwitchDriver | undefined,
  switchMarker?: SwitchMarkerEntry,
): Promise<{ segment: ConversationSegment; continuation: SwitchContinuation }> {
  const prior = manifest.segments[index]!
  const log = unifiedLogPath(manifest)
  const size = wholeLinesEnd(log)
  const start = prior.syncDelivery?.from ?? syncedEnd(manifest, index, size)
  const limit = prior.syncDelivery?.to ?? size
  const available = await allRows(nativeDeltaRows(log, start, limit, manifest, native))
  const all = wholeTurns(available)
  const readTo = all.length === available.length ? limit : (all.at(-1)?.end ?? start)
  // The session holds the conversation up to what this plan read. The leaving
  // engine writes on until its process exits — before the commit, and after
  // the switch marker inside the new segment — and that tail reaches the
  // session from here, never lost behind the segment boundary.
  const source: HandoffSource = {
    ...handoffSource(manifest, manifest, from, target.engine),
    ...(switchMarker ? { switchMarker } : {}),
  }
  const delivery =
    (driver?.continuation?.sync || opensToWrite(driver?.continuation)) && all.length
      ? prepareSegmentDelivery(prior, native, all, source, undefined, () => saveManifest(manifest))
      : prepareDelivery(native, all, source, undefined)
  // Everything the native transcript holds is in the log already: the
  // session's own pump copied it before it stopped, and what Bridge writes
  // into it carries log uuids. Its copy goes on from the file's end as it is
  // NOW — readying it for resume may have rewritten earlier lines (a repair),
  // which makes a byte position saved before meaningless.
  const file = prior.pump.file ?? nativeTranscriptPath(prior)
  const segment: ConversationSegment = {
    engine: target.engine,
    nativeId: prior.nativeId,
    previousNativeIds: prior.previousNativeIds,
    settingsDir: prior.settingsDir,
    model: target.model ?? prior.model,
    startedAt: new Date().toISOString(),
    pump: { file, pos: file ? fileSize(file) : 0 },
    pendingContext: null,
    contextBytes: 0,
    legacyContext: prior.legacyContext,
    syncedTo: start,
    syncDelivery: prior.syncDelivery,
    contextFrom: prior.contextFrom,
    historyBoundary: prior.historyBoundary,
    inputCapacity: driver?.continuation?.budget?.capacity,
  }
  const nativeCapable = Boolean(driver?.continuation?.sync || opensToWrite(driver?.continuation))
  if (!hasTurns(delivery.items) && !delivery.earlier && nativeCapable) {
    // Also retire empty cuts left by older versions. No native write is
    // necessary to acknowledge a range containing only service/own rows.
    prior.syncedTo = readTo
    prior.syncDelivery = null
    segment.syncedTo = readTo
    segment.syncDelivery = null
    saveManifest(manifest)
    if (readTo > start && readTo < size) return resumeHeld(manifest, index, native, from, target, driver, switchMarker)
    return { segment, continuation: { session: 'resume', delivery: 'none' } }
  }
  const deltaBlock = async () => {
    const handoff = await readHandoff(
      log,
      { ...source, delta: true },
      { from: start, to: readTo, firstLine: lineCountBefore(log, start), skip: heldBy(native) },
    )
    segment.pendingContext = handoff?.text ?? null
    segment.contextBytes = handoff ? Buffer.byteLength(handoff.text) : 0
  }
  if (opensToWrite(driver?.continuation)) {
    // Its engine takes the turns once the joining session has the native
    // session open (deliverOpened), which builds the block only if it cannot.
    segment.nativeDelivery = { from: start, to: size }
    return { segment, continuation: { session: 'resume', delivery: 'native' } }
  }
  // Never write an uncommitted switchMarker into an existing native session
  // before commitSwitch: a failed/aborted planSwitch would leave an orphaned
  // record behind. Once committed, deliverSwitchTail appends it from the log.
  const outcome = await syncNative(driver?.continuation, native, delivery.items, {
    conversationId: manifest.id,
    conversationDir: manifest.dir,
    log,
    ...(delivery.earlier ? { earlier: delivery.earlier } : {}),
  })
  if (outcome.kind === 'delivered') {
    // A fact about the native session, kept even if the start then fails.
    prior.syncedTo = readTo
    segment.syncedTo = readTo
    prior.syncDelivery = null
    segment.syncDelivery = null
    prior.syncFallback = null
    saveManifest(manifest)
    if (prior.syncedTo > start && readTo < size)
      return resumeHeld(manifest, index, native, from, target, driver, switchMarker)
    // What the driver wrote is in the log already.
    if (file) segment.pump.pos = fileSize(file)
    return { segment, continuation: { session: 'resume', delivery: 'native' } }
  }
  if (outcome.detail)
    warnLog('Conversation: native sync failed, the delta goes as a hidden block', {
      id: manifest.id,
      engine: prior.engine,
      error: outcome.detail,
    })
  prior.syncFallback = outcome.reason
  await deltaBlock()
  return { segment, continuation: { session: 'resume', delivery: 'block', reason: outcome.reason } }
}

/** The joining engine's earlier native session did not come back when it
 *  started (a lost codex thread): it continues in a new session that gets the
 *  whole conversation. */
export async function resumeLostInPlan(
  plan: SwitchPlan,
  reason: ContinuationFallback,
  continuation?: ConversationContinuation,
): Promise<void> {
  const manifest = plan.existing ? loadManifest(plan.ref.dir) : null
  const target = { engine: plan.segment.engine, model: plan.segment.model }
  if (opensToWrite(continuation) && (await hasWholeTurn(activeRows(unifiedLogPath(plan.ref))))) {
    // The session it started takes the whole conversation natively; the
    // block is built only if that fails (deliverOpened).
    const fresh = await freshSegment(plan, manifest, target, { block: false })
    plan.segment = {
      ...fresh,
      settingsDir: plan.segment.settingsDir,
      inputCapacity: plan.segment.inputCapacity,
      syncedTo: 0,
      nativeDelivery: { from: 0 },
    }
    plan.continuation = { session: 'fresh', delivery: 'native' }
    return
  }
  const fresh = await freshSegment(plan, manifest, target, { switchMarker: plan.switchMarker })
  plan.segment = { ...fresh, settingsDir: plan.segment.settingsDir }
  plan.continuation = { session: 'fresh', delivery: 'block', reason }
}
