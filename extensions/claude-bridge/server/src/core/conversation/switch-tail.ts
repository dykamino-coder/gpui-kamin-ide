// What the leaving engine still wrote while the joining one started.

import path from 'node:path'
import { engineLabel } from './engine-label'
import { buildHandoff, readHandoff } from '../engine/handoff'
import type { HandoffSource } from '../engine/handoff-source'
import { readSingleEngineSwitches } from './switch-record'
import type { ConversationContinuation } from './continuation'
import { heldBy, lastNativeSegment, nativeDeltaRows, syncedEnd } from './native-segments'
import { hasTurns } from './turn-entries'
import { nativeTranscriptPath } from './native-paths'
import { activeSegment, loadManifest, type ConversationManifest } from './manifest'
import { lineCountBefore, wholeLinesEnd } from './log-read'
import { settlePositions } from './moved-positions'
import { readLogEntriesWithSwitches, rowsWithSwitches } from './switched-log'
import { allRows } from './log-rows'
import { hasWholeTurn } from './delivery-read'
import { unifiedLogPath } from './conversation-ref'
import type { SwitchPlan } from './switch-types'
import { handoffSource } from './switch-history'
import { deliverOpened } from './switch-delivery'

/** The source kept producing while the target started. Deliver the final cut
 * before committing, using the same source that will seed the unified log. */
export async function deliverSwitchTail(
  plan: SwitchPlan,
  continuation: ConversationContinuation | undefined,
  opened: string | null,
  final = false,
  nativeOnly = false,
): Promise<void> {
  const manifest = plan.existing ? loadManifest(plan.ref.dir) : null
  const file = manifest ? unifiedLogPath(plan.ref) : (plan.from.transcript?.file ?? nativeTranscriptPath(plan.from))
  if (!file) return
  const to = wholeLinesEnd(file, true)
  const from = plan.segment.syncedTo ?? 0
  if (to <= from) {
    plan.segment.nativeDelivery = null
    return
  }
  if (plan.continuation.delivery === 'block') {
    // A pending block has not been consumed. Rebuild it including the tail;
    // replacing it with only the new bytes would discard the initial history.
    const prior = manifest ? lastNativeSegment(manifest, plan.segment.engine) : null
    const start =
      plan.continuation.session === 'resume' && prior !== null && manifest ? syncedEnd(manifest, prior, to) : 0
    const blockSource: HandoffSource = {
      ...handoffSource(plan.ref, manifest, plan.from, plan.segment.engine),
      ...(plan.continuation.session === 'resume' ? { delta: true } : {}),
      ...(plan.switchMarker ? { switchMarker: plan.switchMarker } : {}),
    }
    const handoff =
      !manifest && plan.continuation.session !== 'resume' && readSingleEngineSwitches(file).length > 0
        ? buildHandoff(
            (await readLogEntriesWithSwitches(file, start, to)).map((i) => i.entry),
            blockSource,
          )
        : await readHandoff(file, blockSource, {
            from: start,
            to,
            firstLine: lineCountBefore(file, start),
            ...(plan.continuation.session === 'resume' && plan.segment.nativeId
              ? { skip: heldBy({ ...plan.segment, nativeId: plan.segment.nativeId }) }
              : {}),
          })
    plan.segment.pendingContext = handoff?.text ?? null
    plan.segment.contextBytes = handoff ? Buffer.byteLength(handoff.text) : 0
    return
  }
  plan.segment.nativeDelivery = { file, from, to }
  await deliverOpened(plan, continuation, opened ?? plan.segment.nativeId, final, nativeOnly)
}

/** A service marker or the target's own entries need no native writer. */
export async function switchTailHasTurns(plan: SwitchPlan, final = false): Promise<boolean> {
  const manifest = plan.existing ? loadManifest(plan.ref.dir) : null
  const nativeSource = nativeTranscriptPath(plan.from)
  const file = manifest ? unifiedLogPath(plan.ref) : (plan.from.transcript?.file ?? nativeSource)
  if (!file) return false
  const from = plan.segment.syncedTo ?? 0
  const to = wholeLinesEnd(file, true)
  const rows = manifest
    ? nativeDeltaRows(file, from, to, manifest, plan.segment)
    : rowsWithSwitches(file, from, to, nativeSource ?? file)
  return final ? hasTurns(await allRows(rows)) : hasWholeTurn(rows)
}

/** A final append may outlive the CLI that was opened for a switch. Retry its
 * durable cut while the native store is closed, before resuming that CLI. */
export async function retryNativeDelivery(
  manifest: ConversationManifest,
  continuation: ConversationContinuation | undefined,
): Promise<void> {
  const segment = activeSegment(manifest)
  if (!segment.nativeDelivery || !segment.nativeId) return
  settlePositions(manifest, unifiedLogPath(manifest))
  const plan: SwitchPlan = {
    ref: { id: manifest.id, dir: manifest.dir },
    existing: true,
    from: segment,
    segment,
    label: engineLabel(segment.engine, segment.model),
    continuation: { session: 'resume', delivery: 'native' },
    sessionsDir: path.dirname(segment.settingsDir),
  }
  await deliverOpened(plan, continuation, segment.nativeId, true, true, 'sync')
}
