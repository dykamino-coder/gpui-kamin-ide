// Which part of the conversation an engine's own session holds already.

import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { lineEngine } from '@kamin/bridge-contracts/engine-accounting'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { NativeSession } from './continuation-context'
import type { LogItem } from './log-read'
import { abandonedRanges, activeRows } from './active-history'
import type { ConversationManifest, ConversationSegment } from './manifest'
import { isSwitchEntry } from './switch-record'
import { UnifiedLog } from './unified-log'

/** The items a native session does not hold: entries its own process wrote
 *  are never given back to it. An engine left mid-answer keeps writing until
 *  its process exits, so its last entries land in the log after the switch
 *  marker — inside what the conversation's later segments hold — and would
 *  otherwise return to it a second time, without their native form. */
export function foreignTo(
  target: Pick<NativeSession, 'engine' | 'nativeId' | 'previousNativeIds'>,
  items: readonly LogItem[],
): LogItem[] {
  const own = heldBy(target)
  return items.filter((item) => !own(item.entry))
}

/** Whether a log entry came from the native session `target` itself: its
 *  engine wrote it under that session's id, or Bridge retained its stream
 *  with the native producer's identity before a canonical row was available. */
export function heldBy(
  target: Pick<NativeSession, 'engine' | 'nativeId' | 'previousNativeIds'>,
): (entry: JsonlEntry) => boolean {
  const ids = new Set([target.nativeId, ...(target.previousNativeIds ?? [])])
  return (entry) => {
    // Switch markers are Bridge-synthesized (never written by a native engine);
    // already-delivered markers are excluded by segment `ownRanges` / `syncedTo`.
    if (isSwitchEntry(entry)) return false
    const origin = entry.bridgeNativeOrigin
    return origin
      ? ids.has(origin.nativeId) && origin.engine === target.engine
      : ids.has(entry.sessionId ?? '') && lineEngine(entry) === target.engine
  }
}

/** Facts saved by the native pump, shared by every return to this store. Old
 *  manifests without these facts keep the identity-based filtering. */
export function nativeLogRanges(
  manifest: ConversationManifest,
  target: Pick<NativeSession, 'engine' | 'settingsDir'> & { nativeId: string | null; previousNativeIds?: string[] },
): Array<{ from: number; to: number }> {
  const ids = new Set([target.nativeId, ...(target.previousNativeIds ?? [])])
  return manifest.segments
    .filter((s) => s.engine === target.engine && s.settingsDir === target.settingsDir && ids.has(s.nativeId))
    .flatMap((s) => s.ownRanges ?? [])
}

export async function* nativeDeltaRows(
  file: string,
  from: number,
  to: number,
  manifest: ConversationManifest,
  target: Pick<NativeSession, 'engine' | 'settingsDir'> & { nativeId: string | null; previousNativeIds?: string[] },
): AsyncGenerator<LogItem> {
  const log = UnifiedLog.of(file)
  const own = heldBy({ ...target, nativeId: target.nativeId ?? '' })
  for await (const row of activeRows(file, from, to, nativeLogRanges(manifest, target)))
    yield* log.missingFrom([row], own)
}

/** A rewind crossed context already sent (or partially written). Appending
 * the replacement cannot retract the abandoned turns from that session.
 * A cut after the replacement already describes the selected branch. */
export async function needsNewContext(file: string, segment: ConversationSegment, synced: number): Promise<boolean> {
  const through = Math.max(synced, segment.syncDelivery?.to ?? 0, segment.ownRanges?.at(-1)?.to ?? 0)
  return (await abandonedRanges(file)).some(([start, end]) => start < through && through <= end)
}

/** Index of the latest segment of `engine` that has a native session. */
export function lastNativeSegment(manifest: ConversationManifest, engine: AgentEngineId): number | null {
  for (let i = manifest.segments.length - 1; i >= 0; i--) {
    const s = manifest.segments[i]!
    if (s.engine === engine && s.nativeId) return i
  }
  return null
}

/** Byte of the unified log up to which segment `index`'s native session holds
 *  the conversation. A segment that is still the active one holds it all
 *  (`logSize`). */
export function syncedEnd(manifest: ConversationManifest, index: number, logSize: number): number {
  const segment = manifest.segments[index]!
  if (segment.syncedTo !== undefined) return segment.syncedTo
  return manifest.segments[index + 1]?.logStart ?? logSize
}

/** The native sessions the conversation can return to: the latest one of each
 *  engine but the running one, with where it is synced to. */
export function idleNativeSessions(
  manifest: ConversationManifest,
  logSize: number,
): Array<{ index: number; segment: ConversationSegment; from: number }> {
  const running = manifest.segments[manifest.active]
  const seen = new Set<AgentEngineId>()
  const out: Array<{ index: number; segment: ConversationSegment; from: number }> = []
  for (let i = manifest.segments.length - 1; i >= 0; i--) {
    const s = manifest.segments[i]!
    if (!s.nativeId) continue
    if (seen.has(s.engine)) continue
    seen.add(s.engine)
    if (running && running.engine === s.engine && running.nativeId === s.nativeId) continue
    out.push({ index: i, segment: s, from: syncedEnd(manifest, i, logSize) })
  }
  return out
}
