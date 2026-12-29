// The joining engine has its session open: the history is written into it.

import { sizeIfPresent } from '../utils/file-state'
import { buildHandoff, readHandoff } from '../engine/handoff'
import type { HandoffSource } from '../engine/handoff-source'
import { readSingleEngineSwitches } from './switch-record'
import { syncNative, type ContinuationFallback, type ConversationContinuation } from './continuation'
import { heldBy, lastNativeSegment, nativeDeltaRows } from './native-segments'
import { hasTurns } from './turn-entries'
import { nativeSerialized, serialized } from './write-queue'
import { nativeTranscriptPath } from './native-paths'
import { warnLog } from '../logging'
import { loadManifest, saveManifest } from './manifest'
import { lineCountBefore, wholeLinesEnd } from './log-read'
import { readLogEntriesWithSwitches, rowsWithSwitches } from './switched-log'
import { readSegmentDelivery } from './delivery-read'
import { unifiedLogPath } from './conversation-ref'
import type { SwitchPlan } from './switch-types'
import { withMarker, handoffSource, rememberBoundary } from './switch-history'

/** The joining session has its engine's native session open — the one it
 *  resumed, or `opened`, the one it started for this conversation: the turns
 *  the switch left to it (continuation syncOpen) go in before its first turn.
 *  On failure the block of the same turns is built then and goes with that
 *  turn instead. */
export async function deliverOpened(
  plan: SwitchPlan,
  continuation: ConversationContinuation | undefined,
  opened: string | null,
  final = false,
  nativeOnly = false,
  operation: 'sync' | 'syncOpen' = 'syncOpen',
): Promise<void> {
  const range = plan.segment.nativeDelivery
  if (!range) return
  const budget = continuation?.budget && {
    ...continuation.budget,
    ...(plan.segment.inputCapacity !== undefined ? { capacity: plan.segment.inputCapacity } : {}),
  }
  const session = plan.continuation.session
  const nativeId = session === 'resume' ? plan.segment.nativeId : opened
  const manifest = plan.existing ? loadManifest(plan.ref.dir) : null
  const log = range.file ?? unifiedLogPath(plan.ref)
  // Unknown is not empty. Resolve a failed final snapshot with a strict read
  // and persist the resulting cut before acknowledging any delivery.
  const size = range.to ?? wholeLinesEnd(log, true)
  // Retry the durable cut unchanged, then drain the rest of the plan's
  // snapshot before the joining session accepts its first user turn.
  const limit = Math.min(plan.segment.syncDelivery?.to ?? size, size)
  // A replacement store has none of the lost store's own ranges or receipts.
  const target = {
    engine: plan.segment.engine,
    nativeId: nativeId ?? '',
    previousNativeIds: session === 'resume' ? plan.segment.previousNativeIds : undefined,
    settingsDir: plan.segment.settingsDir,
    model: plan.segment.model,
  }
  const read = await readSegmentDelivery(
    manifest ? nativeDeltaRows(log, range.from, limit, manifest, target) : rowsWithSwitches(log, range.from, limit),
    plan.segment,
    target,
    handoffSource(plan.ref, manifest, plan.from, target.engine),
    session === 'resume' || (plan.segment.syncedTo ?? 0) > 0 ? undefined : budget,
    !final,
  )
  const through = read.complete ? limit : (read.end ?? range.from)
  // A new session begins with the turns that are over. What the leaving engine
  // goes on writing follows as the tail (deliverSwitchTail).
  const end = range.to === undefined && session === 'fresh' && !final ? through : size
  range.to = end
  if (through <= range.from && end > range.from) return
  // Only when the native delivery fails: the same turns as the hidden block
  // with the first user turn — the delta to a resumed session (without its
  // own entries), the whole conversation to a new one.
  const block = async (reason: ContinuationFallback) => {
    if (nativeOnly) throw new Error(`Native continuation is pending: ${reason}`)
    const source: HandoffSource = {
      ...handoffSource(plan.ref, manifest, plan.from, plan.segment.engine),
      ...(plan.switchMarker ? { switchMarker: plan.switchMarker } : {}),
    }
    const handoff =
      session === 'resume'
        ? await readHandoff(
            log,
            { ...source, delta: true },
            {
              from: range.from,
              to: range.to,
              firstLine: lineCountBefore(log, range.from),
              skip: heldBy({ ...plan.segment, nativeId: plan.segment.nativeId! }),
            },
          )
        : !manifest && readSingleEngineSwitches(log).length > 0
          ? buildHandoff(
              (await readLogEntriesWithSwitches(log, range.from, range.to)).map((i) => i.entry),
              source,
            )
          : await readHandoff(log, source, { from: range.from, to: range.to })
    plan.segment.pendingContext = handoff?.text ?? null
    plan.segment.contextBytes = handoff ? Buffer.byteLength(handoff.text) : 0
    plan.continuation = { session, delivery: 'block', reason }
  }
  if (!nativeId) return block('native_sync_failed')
  const outcome = await nativeSerialized(target, async () => {
    const delivery = read.freeze(() => {
      if (!manifest) return
      const index =
        session === 'resume'
          ? lastNativeSegment(manifest, target.engine)
          : manifest.segments[manifest.active]?.engine === target.engine
            ? manifest.active
            : null
      if (index !== null) manifest.segments[index]!.syncDelivery = plan.segment.syncDelivery
      saveManifest(manifest)
    })
    rememberBoundary(plan.segment, delivery, through)
    const context = {
      timings: plan.deliveryTimings,
      conversationId: plan.ref.id,
      conversationDir: plan.ref.dir,
      log,
      ...(delivery.earlier ? { earlier: delivery.earlier } : {}),
    }
    const includeMarker = session === 'fresh' && !!plan.switchMarker && through === end
    return !hasTurns(delivery.items) && !delivery.earlier && !includeMarker
      ? { kind: 'delivered' as const }
      : syncNative(
          continuation,
          target,
          withMarker(delivery.items, includeMarker ? plan.switchMarker : undefined, through),
          context,
          operation,
        )
  })
  await serialized(plan.ref.id, async () => {
    const saved = plan.existing ? loadManifest(plan.ref.dir) : null
    const index = saved && session === 'resume' ? lastNativeSegment(saved, target.engine) : null
    const prior = saved && index !== null ? saved.segments[index] : undefined
    const active =
      saved && saved.segments[saved.active]?.settingsDir === plan.segment.settingsDir
        ? saved.segments[saved.active]
        : undefined
    if (outcome.kind === 'delivered') {
      plan.segment.syncedTo = through
      plan.segment.pendingContext = null
      plan.segment.contextBytes = 0
      plan.segment.syncDelivery = null
      plan.segment.nativeDelivery = through < end ? { ...range, from: through } : null
      // The session it started holds the conversation now: the segment's.
      if (session === 'fresh') plan.segment.nativeId = nativeId
      // Advance pump.pos past Bridge-written records in file-backed native
      // journals so SegmentPump never copies imported entries back into the log.
      const nativeFile = plan.segment.pump.file ?? nativeTranscriptPath({ ...plan.segment, nativeId })
      const pos = nativeFile ? sizeIfPresent(nativeFile) : undefined
      if (nativeFile && pos !== undefined) {
        plan.segment.pump = { file: nativeFile, pos }
      }
      const patch = {
        syncedTo: through,
        syncFallback: null,
        syncDelivery: null,
        nativeDelivery: plan.segment.nativeDelivery,
        contextFrom: plan.segment.contextFrom,
        historyBoundary: plan.segment.historyBoundary,
        inputCapacity: plan.segment.inputCapacity,
        pump: plan.segment.pump,
      }
      if (prior) Object.assign(prior, patch)
      if (active && active !== prior) Object.assign(active, patch)
    } else {
      if (outcome.detail)
        warnLog('Conversation: native delivery failed, the history goes as a hidden block', {
          id: plan.ref.id,
          engine: target.engine,
          error: outcome.detail,
        })
      if (prior) prior.syncFallback = outcome.reason
    }
    if (saved) saveManifest(saved)
  })
  if (outcome.kind === 'fallback') await block(outcome.reason)
  else if (through > range.from && through < range.to) {
    await deliverOpened(plan, continuation, opened, final, nativeOnly, operation)
  }
}
