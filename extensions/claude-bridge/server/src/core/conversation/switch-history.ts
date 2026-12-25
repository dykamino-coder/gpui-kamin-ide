// The history a joining engine gets, and the log rows it is made from.

import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { buildHandoff } from '../engine/handoff'
import type { HandoffSource } from '../engine/handoff-source'
import { handoffFromLog } from '../engine/transcript-digest'
import { readSingleEngineSwitches, type SwitchMarkerEntry } from './switch-record'
import { slugDirOf } from './native-paths'
import type { ConversationManifest, ConversationSegment } from './manifest'
import { legacyContextReceipts } from './legacy-context'
import { wholeLinesEnd, type LogItem } from './unified-log'
import { readLogEntriesWithSwitches } from './switched-log'
import { type ConversationRef, unifiedLogPath } from './conversation-ref'
import type { SwitchFrom, SwitchPlan } from './switch-types'

export function fileSize(file: string): number {
  try {
    return fs.statSync(file).size
  } catch {
    return 0
  }
}

export function withMarker(items: readonly LogItem[], marker: SwitchMarkerEntry | undefined, at: number): LogItem[] {
  if (!marker || items.some((i) => i.entry.uuid === marker.uuid)) return [...items]
  return [...items, { entry: marker, offset: at, end: at }]
}

export function handoffSource(
  ref: ConversationRef,
  manifest: ConversationManifest | null,
  from: SwitchFrom,
  target: AgentEngineId,
): HandoffSource {
  return {
    conversationId: ref.id,
    messageFileRoots: [ref.dir, from.settingsDir, ...(manifest?.segments.map((s) => s.settingsDir) ?? [])],
    engine: from.engine,
    model: from.model,
    engines: [...new Set([...(manifest?.segments.map((s) => s.engine) ?? []), from.engine])],
    ...(manifest ? { legacyContexts: legacyContextReceipts(manifest, unifiedLogPath(manifest)) } : {}),
    target,
  }
}

/** A new native session that gets the whole conversation as a hidden block
 *  (`block: false`: the caller delivers it otherwise). */
export async function freshSegment(
  plan: Pick<SwitchPlan, 'ref' | 'from' | 'existing' | 'sessionsDir'>,
  manifest: ConversationManifest | null,
  target: { engine: AgentEngineId; model: string | null },
  options: { block?: boolean; switchMarker?: SwitchMarkerEntry } = {},
): Promise<ConversationSegment> {
  // The first switch reads the chat's transcript, which the log starts as a
  // byte copy of (commitSwitch): its positions are the log's.
  const nativeSource = path.join(slugDirOf(plan.from.settingsDir), `${plan.from.nativeId}.jsonl`)
  const file = manifest ? unifiedLogPath(plan.ref) : (plan.from.transcript?.file ?? nativeSource)
  // Taken before the read: what the leaving engine writes from here on is
  // after it, and reaches the new session later (`syncedTo`).
  const syncedTo = wholeLinesEnd(file)
  const source: HandoffSource = {
    ...handoffSource(plan.ref, manifest, plan.from, target.engine),
    ...(options.switchMarker ? { switchMarker: options.switchMarker } : {}),
  }
  const handoff =
    options.block === false
      ? null
      : !manifest && readSingleEngineSwitches(nativeSource).length > 0
        ? buildHandoff(
            (await readLogEntriesWithSwitches(file, 0, syncedTo, nativeSource)).map((i) => i.entry),
            source,
          )
        : await handoffFromLog(file, source)
  return {
    engine: target.engine,
    nativeId: null,
    settingsDir: path.join(plan.sessionsDir, randomUUID()),
    model: target.model,
    startedAt: new Date().toISOString(),
    pump: { file: null, pos: 0 },
    pendingContext: handoff?.text ?? null,
    contextBytes: handoff ? Buffer.byteLength(handoff.text) : 0,
    legacyContext: null,
    syncedTo,
  }
}

export function rememberBoundary(
  segment: ConversationSegment,
  delivery: { items: readonly { offset: number }[]; earlier?: string },
  end: number,
): void {
  if (!delivery.earlier) return
  segment.contextFrom = delivery.items[0]?.offset ?? end
  segment.historyBoundary = delivery.earlier
}
