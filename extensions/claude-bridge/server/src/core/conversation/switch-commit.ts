// The joining engine runs: the conversation moves to its segment.

import fs from 'node:fs'
import path from 'node:path'
import { copyDigest, forgetDigest } from '../engine/transcript-digest'
import { slugDirOf } from './native-paths'
import { infoLog } from '../logging'
import { loadManifest, replaceManifest, UnreadableManifestError, type ConversationManifest } from './manifest'
import { UnifiedLog } from './unified-log'
import { lastUuidIn, wholeLinesEnd } from './log-read'
import { positionInLog, seedUnifiedLog, stageUnifiedLog } from './switched-log'
import { copyNotices } from './notices-file'
import { unifiedLogPath } from './conversation-ref'
import type { SwitchPlan } from './switch-types'
import { fileSize } from './switch-history'

/** A smaller transcript is copied by commitSwitch at once. */
const STAGE_FROM = 4 * 1024 * 1024

/** Write what a chat that becomes a conversation begins with, before
 *  commitSwitch has to: its digest and most of its log (seedUnifiedLog). */
export async function stageSwitchLog(plan: SwitchPlan): Promise<void> {
  if (plan.existing) return
  const source = path.join(slugDirOf(plan.from.settingsDir), `${plan.from.nativeId}.jsonl`)
  const file = plan.from.transcript?.file ?? source
  if (fileSize(file) < STAGE_FROM) return
  const log = unifiedLogPath(plan.ref)
  plan.staged = await stageUnifiedLog(log, file, source)
  if (plan.staged.inserted.length === 0) await copyDigest(source, log)
}

/** The joining engine runs: move the conversation to its segment. */
export function commitSwitch(plan: SwitchPlan): ConversationManifest {
  let manifest = plan.existing ? loadManifest(plan.ref.dir) : null
  if (plan.existing && !manifest) throw new UnreadableManifestError()
  if (!manifest) {
    // First switch: the chat becomes a conversation whose first segment is
    // the chat so far; the unified log starts as a copy of its transcript.
    fs.mkdirSync(plan.ref.dir, { recursive: true })
    const source = path.join(slugDirOf(plan.from.settingsDir), `${plan.from.nativeId}.jsonl`)
    const log = unifiedLogPath(plan.ref)
    const inserted = seedUnifiedLog(log, plan.from.transcript?.file ?? source, source, plan.staged)
    plan.staged = undefined
    copyNotices(source, log)
    const nativeEnd = plan.from.transcript?.nativeEnd ?? wholeLinesEnd(source)
    const ownEnd = positionInLog(inserted, nativeEnd)
    for (const key of ['syncedTo', 'contextFrom'] as const)
      if (plan.segment[key]) plan.segment[key] = positionInLog(inserted, plan.segment[key])
    manifest = {
      version: 1,
      id: plan.ref.id,
      dir: plan.ref.dir,
      createdAt: new Date().toISOString(),
      segments: [
        {
          engine: plan.from.engine,
          nativeId: plan.from.nativeId,
          settingsDir: plan.from.settingsDir,
          model: plan.from.model,
          ...(plan.from.effort ? { effort: plan.from.effort } : {}),
          startedAt: new Date().toISOString(),
          pump: { file: source, pos: nativeEnd },
          logStart: 0,
          ownRanges: [{ from: 0, to: ownEnd }],
          // Bridge's staged interrupted text is not in this native session yet.
          ...(plan.from.transcript ? { syncedTo: ownEnd } : {}),
        },
      ],
      active: 0,
    }
    infoLog('Conversation: chat becomes multi-engine', {
      id: plan.ref.id,
      from: plan.from.nativeId,
      engine: plan.from.engine,
    })
  }
  const log = UnifiedLog.of(unifiedLogPath(plan.ref))
  const beforeMarker = log.size()
  const segment = { ...plan.segment, startedAt: new Date().toISOString(), logStart: beforeMarker }
  const marker = plan.switchMarker
  try {
    const committed = log.appendSwitchMarker(
      {
        engine: segment.engine,
        model: segment.model,
        label: plan.label,
        fromEngine: plan.from.engine,
        fromModel: plan.from.model,
        ...(marker ? { uuid: marker.uuid, timestamp: marker.timestamp } : {}),
      },
      plan.ref.id,
    )
    // A driver can deliver the delta without extending its local journal.
    // The next native child then continues the whole chat at this marker.
    const { file, pos } = segment.pump
    segment.join = { native: file && pos ? lastUuidIn(file, pos) : null, shared: committed.uuid }
    if (segment.historyBoundary) log.appendHistoryBoundary(segment, plan.ref.id, true)
    // When the target already captured everything up to `beforeMarker` (plus
    // `plan.switchMarker`), advance syncedTo past the committed marker so
    // post-commit tail checks do not trigger a redundant reopen or re-delivery.
    // Resumed native sessions do not receive an uncommitted marker before
    // commitSwitch; deliverSwitchTail appends the committed marker afterwards.
    if (
      marker &&
      segment.syncedTo === beforeMarker &&
      (plan.continuation.session === 'fresh' || plan.continuation.delivery === 'block')
    ) {
      segment.syncedTo = log.size()
    }
    replaceManifest(manifest, {
      ...manifest,
      segments: [
        ...manifest.segments.map((s, i) =>
          i === manifest!.active && plan.from.effort ? { ...s, effort: plan.from.effort } : s,
        ),
        segment,
      ],
      active: manifest.segments.length,
    })
  } catch (error) {
    log.rollback(segment.logStart)
    forgetDigest(log.file)
    throw error
  }
  // The switch marker is now in the unified log; post-commit tail deliveries
  // read it from the log and must not synthesize a duplicate copy.
  plan.switchMarker = undefined
  plan.segment = segment
  return manifest
}
