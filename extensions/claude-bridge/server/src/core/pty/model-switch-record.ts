// In-engine model switch recording across Claude, ChatGPT-Codex and Antigravity.
//
// Writes one canonical `system/engine_switch` record for every model change
// inside an engine, delivers the synthetic notice to the active engine's native
// context (or next turn for live in-place switches), and syncs idle engines.

import fs from 'node:fs'
import type { AgentEngineId } from '../../shared/agent-events'
import type { PtySession } from './types'
import { engineOrLegacy } from '../engine/engines'
import { forgetDigest } from '../engine/transcript-digest'
import {
  nativeSerialized,
  syncNative,
  type ConversationContinuation,
  type NativeSession,
} from '../conversation/continuation'
import { activeSegment, loadManifest, saveManifest } from '../conversation/manifest'
import { engineLabel, nativeTranscriptPath, noteSegmentModel, unifiedLogPath } from '../conversation/conversation'
import {
  appendSingleEngineSwitch,
  buildSwitchEntry,
  formatSwitchNotice,
  singleEngineSwitchesPath,
  type SwitchMarkerEntry,
} from '../conversation/switch-record'
import { UnifiedLog, lastUuidIn, wholeLinesEnd, type LogItem } from '../conversation/unified-log'
import { appendAntigravityTranscriptMarker } from './antigravity-transcript'
import { rollbackAntigravityImport } from './antigravity-journal'
import { scheduleConversationSync } from './conversation-sync'
import { noteLiveModelSwitch } from './model-switch-note'
import { codexBinding } from './session-codex'
import { conversationIdentityStamp } from './session-conversation-identity'
import { trySendToClient } from './session-io'

export { forgetLiveModelSwitch, noteLiveModelSwitch, peekModelSwitchNote } from './model-switch-note'

function fileSize(file: string | null): number {
  if (!file) return 0
  try {
    return fs.statSync(file).size
  } catch {
    return 0
  }
}

async function driverContinuation(engine: AgentEngineId): Promise<ConversationContinuation | undefined> {
  // Loaded on use: engine-drivers pulls every engine launcher.
  const { engineDriver } = await import('./engine-drivers')
  return engineDriver(engine).continuation
}

async function deliverSwitchNative(
  continuation: ConversationContinuation | undefined,
  target: NativeSession,
  item: LogItem,
  context: { conversationId: string; conversationDir?: string; log: string },
  op: 'sync' | 'syncOpen',
): Promise<boolean> {
  if (!continuation?.[op]) return false
  const outcome = await nativeSerialized(target, () => syncNative(continuation, target, [item], context, op))
  return outcome.kind === 'delivered'
}

function makeSwitch(
  engine: AgentEngineId,
  fromModel: string | null,
  toModel: string,
  sessionId: string,
  parentUuid?: string | null,
): SwitchMarkerEntry {
  return buildSwitchEntry({
    from: { engine, model: fromModel },
    to: { engine, model: toModel, label: engineLabel(engine, toModel) },
    sessionId,
    ...(parentUuid !== undefined ? { parentUuid } : {}),
  })
}

function snapshotClaudeFile(
  nativeFile: string | null,
): { size: number; cursorFile: string; cursorRaw: Buffer | null } | null {
  if (!nativeFile || !fs.existsSync(nativeFile)) return null
  const cursorFile = `${nativeFile}.bridge-sync.json`
  let cursorRaw: Buffer | null = null
  try {
    if (fs.existsSync(cursorFile)) cursorRaw = fs.readFileSync(cursorFile)
  } catch {
    cursorRaw = null
  }
  return { size: fileSize(nativeFile), cursorFile, cursorRaw }
}

function restoreClaudeFile(
  nativeFile: string | null,
  snap: { size: number; cursorFile: string; cursorRaw: Buffer | null } | null,
): void {
  if (!nativeFile || !snap) return
  try {
    if (fs.existsSync(nativeFile)) fs.truncateSync(nativeFile, snap.size)
    if (snap.cursorRaw !== null) fs.writeFileSync(snap.cursorFile, snap.cursorRaw, { mode: 0o600 })
    else fs.rmSync(snap.cursorFile, { force: true })
  } catch {
    /* best effort */
  }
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
): Promise<{ marker: SwitchMarkerEntry; delivered: boolean; undo: () => void }> {
  const conv = session.conversation!
  const log = UnifiedLog.of(unifiedLogPath(conv))
  const before = log.size()
  const marker = log.appendSwitchMarker(
    { engine, model: toModel, label: engineLabel(engine, toModel), fromEngine: engine, fromModel },
    conv.id,
  ) as SwitchMarkerEntry
  const after = log.size()
  const manifest = loadManifest(conv.dir)
  const seg = manifest ? activeSegment(manifest) : null
  const prevSyncedTo = seg?.syncedTo
  const prevOwnRanges = seg?.ownRanges ? seg.ownRanges.map((r) => ({ ...r })) : undefined
  const prevPump = seg?.pump ? { ...seg.pump } : undefined
  const nativeFile = seg && engine === 'claude' ? (seg.pump.file ?? nativeTranscriptPath(seg)) : null
  const claudeSnap = op === 'sync' && engine === 'claude' ? snapshotClaudeFile(nativeFile) : null
  const continuation = await driverContinuation(engine)
  const delivered = seg?.nativeId
    ? await deliverSwitchNative(
        continuation,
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
    if (op === 'sync' && engine === 'claude' && nativeFile) {
      seg.pump = { file: nativeFile, pos: fileSize(nativeFile) }
    }
    saveManifest(manifest)
  }
  scheduleConversationSync(conv)
  return {
    marker,
    delivered,
    undo: () => {
      try {
        log.rollback(before)
        forgetDigest(log.file)
      } catch {
        /* best effort */
      }
      if (delivered && seg && manifest) {
        try {
          seg.ownRanges = prevOwnRanges
          seg.syncedTo = prevSyncedTo
          if (prevPump) seg.pump = prevPump
          saveManifest(manifest)
        } catch {
          /* best effort */
        }
        if (op === 'sync' && engine === 'claude') restoreClaudeFile(nativeFile, claudeSnap)
        if (op === 'sync' && engine === 'antigravity' && seg.nativeId) {
          try {
            rollbackAntigravityImport(seg.nativeId, marker.uuid)
          } catch {
            /* best effort */
          }
        }
      }
    },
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
  if (engine === 'codex') {
    const binding = codexBinding(session)
    const marker = makeSwitch(engine, fromModel, toModel, nativeId)
    binding?.appendSwitchMarker(marker)
    const delivered = await deliverSwitchNative(
      await driverContinuation(engine),
      { engine, nativeId, settingsDir: session.settingsDir, model: toModel },
      { entry: marker, offset: 0, end: 0 },
      { conversationId: nativeId, log: binding?.transcriptPath ?? '' },
      'syncOpen',
    )
    if (!delivered) noteLiveModelSwitch(session, formatSwitchNotice(marker))
  } else if (engine === 'claude') {
    const nativeFile = nativeTranscriptPath({ settingsDir: session.settingsDir, nativeId })
    if (!nativeFile || !fs.existsSync(nativeFile)) return
    const marker = makeSwitch(engine, fromModel, toModel, nativeId, lastUuidIn(nativeFile))
    appendSingleEngineSwitch(nativeFile, wholeLinesEnd(nativeFile), marker)
    trySendToClient(session.ws, { type: 'jsonl:entries', ...conversationIdentityStamp(session), entries: [marker] })
    noteLiveModelSwitch(session, formatSwitchNotice(marker))
  }
}

/** Record a restart-based model change (Antigravity `--model`, Claude restart)
 *  while the previous CLI process is stopped. Returns an undo rollback hook. */
export async function recordRestartModelSwitch(
  session: PtySession,
  fromModel: string | null,
  toModel: string,
): Promise<() => void> {
  if (!toModel || toModel === fromModel) return () => {}
  const engine = engineOrLegacy(session.engine)
  if (session.conversation) {
    return (await appendMultiEngineSwitch(session, engine, fromModel, toModel, 'sync')).undo
  }
  const nativeId = session.cliConversationId
  if (!nativeId) return () => {}
  const nativeFile = nativeTranscriptPath({ settingsDir: session.settingsDir, nativeId })
  const continuation = await driverContinuation(engine)
  if (engine === 'antigravity') {
    const marker = makeSwitch(engine, fromModel, toModel, nativeId)
    const undoTranscript = nativeFile ? appendAntigravityTranscriptMarker(nativeFile, marker) : () => {}
    const delivered = await deliverSwitchNative(
      continuation,
      { engine, nativeId, settingsDir: session.settingsDir, model: toModel },
      { entry: marker, offset: 0, end: 0 },
      { conversationId: nativeId, log: nativeFile ?? '' },
      'sync',
    )
    return () => {
      undoTranscript()
      if (delivered) {
        try {
          rollbackAntigravityImport(nativeId, marker.uuid)
        } catch {
          /* best effort */
        }
      }
    }
  }
  if (engine === 'claude' && nativeFile && fs.existsSync(nativeFile)) {
    const afterByte = wholeLinesEnd(nativeFile)
    const marker = makeSwitch(engine, fromModel, toModel, nativeId, lastUuidIn(nativeFile))
    const sidecarPath = singleEngineSwitchesPath(nativeFile)
    const sidecarBefore = fileSize(sidecarPath)
    const claudeSnap = snapshotClaudeFile(nativeFile)
    appendSingleEngineSwitch(nativeFile, afterByte, marker)
    const delivered = await deliverSwitchNative(
      continuation,
      { engine, nativeId, settingsDir: session.settingsDir, model: toModel },
      { entry: marker, offset: afterByte, end: afterByte },
      { conversationId: nativeId, log: nativeFile },
      'sync',
    )
    return () => {
      try {
        if (fs.existsSync(sidecarPath)) fs.truncateSync(sidecarPath, sidecarBefore)
      } catch {
        /* best effort */
      }
      if (delivered) restoreClaudeFile(nativeFile, claudeSnap)
    }
  }
  return () => {}
}
