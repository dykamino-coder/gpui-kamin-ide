// A chat whose engine holds more of the other engines' work than it can take:
// earlier Bridge versions wrote it into the waiting session without a bound,
// until not even a compaction fitted. The chat goes on in a new session of the
// same engine with the newest part of the conversation.

import path from 'node:path'
import { infoLog } from '../logging'
import { compactionPoint, nativePortionLimit } from '../engine/native-capacity'
import { opensToWrite } from './continuation'
import { unifiedLogPath } from './conversation-ref'
import { overfilled } from './held-context'
import { wholeLinesEnd } from './log-read'
import { activeSegment, saveManifest, type ConversationManifest, type ConversationSegment } from './manifest'
import { settlePositions } from './moved-positions'
import { restartSegmentFresh } from './segment-restore'
import { handoffSource } from './switch-history'
import { seedSegment } from './switch-seed'
import type { SwitchDriver } from './switch-types'
import { UnifiedLog } from './unified-log'

/** The segment to go on in; the active one when it has room. */
export async function healOverfilled(
  manifest: ConversationManifest,
  driver: SwitchDriver,
): Promise<ConversationSegment> {
  const segment = activeSegment(manifest)
  const { continuation } = driver
  const estimate = continuation?.budget?.estimate
  if (!segment.nativeId || !estimate || manifest.segments.length < 2) return segment
  const capacity = await driver.nativeCapacity?.(segment.model)
  if (!capacity) return segment
  const log = unifiedLogPath(manifest)
  settlePositions(manifest, log)
  const from = { ...segment, model: segment.model }
  const source = handoffSource(manifest, manifest, from, segment.engine)
  const query = { log, manifest, index: manifest.active, to: wholeLinesEnd(log), source, estimate }
  if (!(await overfilled(query, compactionPoint(capacity)))) return segment
  infoLog('Conversation: the session holds more than its engine can take, starting a new one', {
    id: manifest.id,
    engine: segment.engine,
    nativeId: segment.nativeId,
  })
  if (opensToWrite(continuation)) return restartSegmentFresh(manifest)
  const seeded = await seedSegment(
    {
      ref: { id: manifest.id, dir: manifest.dir },
      from,
      existing: true,
      sessionsDir: path.dirname(segment.settingsDir),
    },
    manifest,
    { engine: segment.engine, model: segment.model },
    {
      ...driver,
      continuation: { ...continuation, budget: { ...continuation!.budget!, capacity: nativePortionLimit(capacity) } },
    },
  )
  if (!('segment' in seeded)) return restartSegmentFresh(manifest)
  const next: ConversationSegment = { ...seeded.segment, effort: segment.effort, logStart: query.to }
  if (next.historyBoundary) UnifiedLog.of(log).appendHistoryBoundary(next, manifest.id, true)
  manifest.segments.push(next)
  manifest.active = manifest.segments.length - 1
  saveManifest(manifest)
  return next
}
