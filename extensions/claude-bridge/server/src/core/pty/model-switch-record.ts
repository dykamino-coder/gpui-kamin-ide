import { rollbackRestart } from './restart-rollback'
// In-engine model switch recording across Claude, ChatGPT-Codex and Antigravity.
//
// Writes one canonical `system/engine_switch` record for every model change
// inside an engine, delivers the synthetic notice to the active engine's native
// context (or next turn for live in-place switches), and syncs idle engines.
// Where an engine keeps that record and how it is undone is the engine
// driver's (`modelSwitch`, model-switch-native.ts); nothing here names one.

import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { PtySession } from '../types/pty'
import type { EngineDriver } from './engine-driver'
import { engineOrLegacy } from '../engine/engines'
import { forgetDigest } from '../engine/transcript-digest'
import { activeSegment, loadManifest, saveManifest } from '../conversation/manifest'
import { engineLabel } from '../conversation/engine-label'
import { noteSegmentModel } from '../conversation/running-segment'
import { unifiedLogPath } from '../conversation/conversation-ref'
import { formatSwitchNotice, type SwitchMarkerEntry } from '../conversation/switch-record'
import { UnifiedLog } from '../conversation/unified-log'
import { scheduleConversationSync } from './conversation-sync'
import { noteLiveModelSwitch } from './model-switch-note'
import { deliverSwitchNative, type ConversationSwitchStep, type SwitchContext } from './model-switch-native'

export { forgetLiveModelSwitch, noteLiveModelSwitch, peekModelSwitchNote } from './model-switch-note'

async function driverOf(engine: AgentEngineId): Promise<EngineDriver> {
  // Loaded on use: engine-drivers pulls every engine launcher.
  const { engineDriver } = await import('./engine-drivers')
  return engineDriver(engine)
}

async function switchContext(
  engine: AgentEngineId,
  fromModel: string | null,
  toModel: string,
): Promise<{ driver: EngineDriver; switched: SwitchContext }> {
  const driver = await driverOf(engine)
  return { driver, switched: { engine, fromModel, toModel, continuation: driver.continuation } }
}

function addOwnRange(
  ranges: Array<{ from: number; to: number }> | undefined,
  from: number,
  to: number,
): Array<{ from: number; to: number }> {
  const next = ranges ? ranges.map((r) => ({ ...r })) : []
  const last = next[next.length - 1]
  if (last && last.to >= from) {
    last.to = Math.max(last.to, to)
  } else {
    next.push({ from, to })
  }
  return next
}

export async function appendMultiEngineSwitch(
  session: PtySession,
  engine: AgentEngineId,
  fromModel: string | null,
  toModel: string,
  op: 'sync' | 'syncOpen',
): Promise<{ marker: SwitchMarkerEntry; delivered: boolean; undo: () => void | Promise<void> }> {
  const conv = session.conversation!
  const { driver, switched } = await switchContext(engine, fromModel, toModel)
  const manifest = loadManifest(conv.dir)
  const seg = manifest ? activeSegment(manifest) : null
  const prevSyncedTo = seg?.syncedTo
  const prevOwnRanges = seg?.ownRanges ? seg.ownRanges.map((r) => ({ ...r })) : undefined
  const prevPump = seg?.pump ? { ...seg.pump } : undefined
  let step: ConversationSwitchStep | undefined
  const log = UnifiedLog.of(unifiedLogPath(conv))
  const before = log.size()
  const marker = log.appendSwitchMarker(
    { engine, model: toModel, label: engineLabel(engine, toModel), fromEngine: engine, fromModel },
    conv.id,
    (entry) => {
      if (seg) step = driver.modelSwitch?.conversation?.(seg, op, entry as SwitchMarkerEntry)
    },
  ) as SwitchMarkerEntry
  let delivered = false
  const undo = () =>
    rollbackRestart({
      log: () => log.rollback(before),
      digest: () => forgetDigest(log.file),
      manifest: () => {
        if (!delivered || !seg || !manifest) return
        seg.ownRanges = prevOwnRanges
        seg.syncedTo = prevSyncedTo
        if (prevPump) seg.pump = prevPump
        saveManifest(manifest)
      },
      native: () => step?.undo?.(),
    })
  try {
    const after = log.size()
    delivered = seg?.nativeId
      ? await deliverSwitchNative(
          switched.continuation,
          {
            engine,
            nativeId: seg.nativeId,
            previousNativeIds: seg.previousNativeIds,
            settingsDir: seg.settingsDir,
            model: toModel,
          },
          { entry: marker, offset: before, end: after },
          { conversationId: conv.id, conversationDir: conv.dir, log: log.file },
          op,
        )
      : false
    if (delivered && seg && manifest) {
      // The active native session now holds this switch marker: record it in
      // ownRanges and advance syncedTo so returning to this engine later never
      // re-injects the same notice.
      seg.ownRanges = addOwnRange(seg.ownRanges, before, after)
      if (seg.syncedTo === undefined || seg.syncedTo >= before) seg.syncedTo = after
      step?.delivered?.(seg)
      saveManifest(manifest)
    }
    scheduleConversationSync(conv)
    return { marker, delivered, undo }
  } catch (error) {
    await undo()
    throw error
  }
}

/** Record an in-place model change (Claude `/model`, Codex `setModel`). */
export async function recordInPlaceModelSwitch(
  session: PtySession,
  fromModel: string | null,
  toModel: string,
): Promise<void> {
  if (!toModel || toModel === fromModel) return
  const engine = engineOrLegacy(session.engine)
  if (session.conversation) {
    noteSegmentModel(session.conversation, toModel)
    const { marker, delivered } = await appendMultiEngineSwitch(session, engine, fromModel, toModel, 'syncOpen')
    if (!delivered) noteLiveModelSwitch(session, formatSwitchNotice(marker))
    return
  }
  const nativeId = session.cliConversationId
  if (!nativeId) return
  const { driver, switched } = await switchContext(engine, fromModel, toModel)
  await driver.modelSwitch?.inPlace?.(session, nativeId, switched)
}

/** Record a restart-based model change (Antigravity `--model`, Claude restart)
 *  while the previous CLI process is stopped. Returns an undo rollback hook. */
export async function recordRestartModelSwitch(
  session: PtySession,
  fromModel: string | null,
  toModel: string,
): Promise<() => void | Promise<void>> {
  if (!toModel || toModel === fromModel) return () => {}
  const engine = engineOrLegacy(session.engine)
  if (session.conversation) {
    return (await appendMultiEngineSwitch(session, engine, fromModel, toModel, 'sync')).undo
  }
  const nativeId = session.cliConversationId
  if (!nativeId) return () => {}
  const { driver, switched } = await switchContext(engine, fromModel, toModel)
  return (await driver.modelSwitch?.restart?.(session, nativeId, switched)) ?? (() => {})
}
