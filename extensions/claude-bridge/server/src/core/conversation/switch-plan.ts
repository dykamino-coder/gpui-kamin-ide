// Engine switch inside one chat: the conversation-level steps (manifest.ts).
// Session processes are stopped and started by session-core; everything here
// is file work on the conversation — fast and without any model call, so the
// switch costs no more than starting a chat. An engine that ran in the
// conversation before continues its own native session (continuation.ts).
//
// A switch is two-phase. planSwitch only reads: the new segment and its
// history. The joining engine is started next; only when it runs does
// commitSwitch move the conversation to it (seed the log, write the marker,
// update the manifest). A start that fails leaves the conversation as it was,
// with the leaving engine still running.

import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { engineLabel } from './engine-label'
import { keptSessionLimit, nativePortionLimit, type NativeCapacity } from '../engine/native-capacity'
import { buildSwitchEntry } from './switch-record'
import type { ContinuationFallback } from './continuation'
import { lastNativeSegment } from './native-segments'
import { nativeTranscriptPath } from './native-paths'
import { loadManifest, type ConversationManifest } from './manifest'
import { UnifiedLog } from './unified-log'
import { settlePositions } from './moved-positions'
import { exceedsContext } from './context-cost'
import { overfilled } from './held-context'
import { wholeLinesEnd } from './log-read'
import { unifiedLogPath } from './conversation-ref'
import type { SwitchFrom, SwitchPlan, SwitchDriver } from './switch-types'
import { handoffSource, freshSegment } from './switch-history'
import { seedSegment } from './switch-seed'
import { resumeSegment } from './switch-resume'

/** What a switch to `target` will do. It does not touch the conversation (a
 *  failed start changes nothing); it may bring the joining engine's own idle
 *  native session up to date, which is recorded on that session's segment.
 *  Null when the chat has no conversation to carry (no native session yet):
 *  the switch is a plain restart on the other engine. */
export async function planSwitch(opts: {
  manifest: ConversationManifest | null
  sessionsDir: string
  from: SwitchFrom
  target: { engine: AgentEngineId; model: string | null }
  driver?: SwitchDriver
  /** Resolves once no stopping process writes a native store. */
  storeFree?: (settingsDir: string) => Promise<void>
}): Promise<SwitchPlan | null> {
  const { manifest, from, target } = opts
  if (!manifest && !from.nativeId) return null
  if (manifest) settlePositions(manifest, unifiedLogPath(manifest))
  const id = manifest?.id ?? randomUUID()
  const dir = manifest?.dir ?? path.join(opts.sessionsDir, id)
  const base = { ref: { id, dir }, existing: Boolean(manifest), from, sessionsDir: opts.sessionsDir }
  const label = engineLabel(target.engine, target.model)
  const switchMarker = buildSwitchEntry({
    from: { engine: from.engine, model: from.model },
    to: { engine: target.engine, model: target.model, label },
    sessionId: id,
  })
  const capacity = await opts.driver?.nativeCapacity?.(target.model)
  const limit = capacity ? nativePortionLimit(capacity) : null
  const driver =
    limit !== null && opts.driver?.continuation?.budget
      ? {
          ...opts.driver,
          continuation: {
            ...opts.driver.continuation,
            budget: { ...opts.driver.continuation.budget, capacity: limit },
          },
        }
      : opts.driver
  const prior = manifest ? lastNativeSegment(manifest, target.engine) : null
  let reason: ContinuationFallback | undefined
  // An engine that cannot continue a native session starts a new one.
  if (manifest && prior !== null && opts.driver?.resume === 'unsupported') reason = 'no_native_resume'
  else if (manifest && prior !== null) {
    await opts.storeFree?.(manifest.segments[prior]!.settingsDir)
    if (await returnsFull(manifest, prior, from, capacity, driver)) reason = 'native_session_full'
    else {
      const resumed = await resumeSegment(manifest, prior, from, target, driver, switchMarker)
      if ('segment' in resumed) return { ...base, label, switchMarker, ...resumed }
      reason = resumed.reason
    }
  }
  const seeded = await seedSegment(base, manifest, target, driver, switchMarker)
  if ('segment' in seeded) return { ...base, label, switchMarker, ...seeded }
  // A seed the driver never tried does not hide why its own session failed.
  if (seeded.reason && !(seeded.reason === 'no_native_seed' && reason)) reason = seeded.reason
  return {
    ...base,
    label,
    switchMarker,
    segment: await freshSegment(base, manifest, target, { switchMarker }),
    continuation: { session: 'fresh', delivery: 'block', ...(reason ? { reason } : {}) },
  }
}

/** Whether the engine's own session would compact as soon as it is used again:
 *  a new one with the newest part of the conversation serves better. */
async function returnsFull(
  manifest: ConversationManifest,
  index: number,
  from: SwitchFrom,
  capacity: NativeCapacity | undefined,
  driver: SwitchDriver | undefined,
): Promise<boolean> {
  const limit = capacity ? keptSessionLimit(capacity) : null
  const estimate = driver?.continuation?.budget?.estimate
  if (limit === null || !estimate) return false
  const log = unifiedLogPath(manifest)
  const source = handoffSource(manifest, manifest, from, manifest.segments[index]!.engine)
  return overfilled({ log, manifest, index, to: wholeLinesEnd(log), source, estimate }, limit)
}

/** A source can grow while a first-join target starts. Rebuild only that new
 * store when its context no longer fits; an existing native context stays intact. */
export async function refreshSwitchContext(plan: SwitchPlan, driver: SwitchDriver): Promise<SwitchPlan | null> {
  // The archive is not the live native context: the CLI may have compacted
  // it already. A return keeps that context and appends only the missed turns.
  if (plan.continuation.session === 'resume') return null
  const manifest = plan.existing ? loadManifest(plan.ref.dir) : null
  const file = manifest ? unifiedLogPath(plan.ref) : (plan.from.transcript?.file ?? nativeTranscriptPath(plan.from))
  const continuation = driver.continuation
  if (!file || plan.segment.inputCapacity === undefined || !continuation?.budget) return null
  const scoped = {
    ...continuation,
    budget: { ...continuation.budget, capacity: plan.segment.inputCapacity },
  }
  const source = handoffSource(plan.ref, manifest, plan.from, plan.segment.engine)
  if (!(await exceedsContext(file, plan.segment, source, scoped))) return null
  const replacement = await seedSegment(
    plan,
    manifest,
    {
      engine: plan.segment.engine,
      model: plan.segment.model,
    },
    { ...driver, continuation: scoped },
    plan.switchMarker,
  )
  if (!('segment' in replacement))
    throw new Error(`Could not prepare bounded native history: ${replacement.reason ?? 'history unavailable'}`)
  const previous = { ...plan, segment: plan.segment, continuation: plan.continuation }
  plan.segment = replacement.segment
  plan.continuation = replacement.continuation
  // The caller must stop the previous target's writer before discarding it.
  return previous
}

/** Publish exactly the same receipt the target received, without changing
 * any user or assistant message in the archived conversation. */
export function publishHistoryBoundary(plan: SwitchPlan): void {
  if (!plan.segment.historyBoundary) return
  UnifiedLog.of(unifiedLogPath(plan.ref)).appendHistoryBoundary(plan.segment, plan.ref.id)
}
