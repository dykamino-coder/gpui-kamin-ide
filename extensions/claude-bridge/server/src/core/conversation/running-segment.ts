// The segment that runs now: its transcript, model and effort.

import fs from 'node:fs'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { slugDirOf } from './native-paths'
import { warnLog } from '../logging'
import {
  activeSegment,
  loadManifest,
  saveManifest,
  type ConversationManifest,
  type ConversationSegment,
} from './manifest'
import { lastUuidIn, nextLineStart, readLogEntries } from './log-read'
import { isSwitchEntry } from './switch-record'
import { SegmentPump } from './segment-pump'
import { UnifiedLog } from './unified-log'
import { type ConversationRef, unifiedLogPath } from './conversation-ref'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.conversation.running-segment')

/** Before the first copied turn an older manifest still has the original
 * native cursor. Recover just that link. Never treat a later cursor as
 * the join: a replacement would then erase the segment's other turns. */
function legacyMarker(segment: ConversationSegment, log: UnifiedLog): string | undefined {
  const { file, pos } = segment.pump
  const at = segment.logStart
  if (segment.join || !at || segment.ownRanges?.length || at >= log.size()) return
  const end = nextLineStart(log.file, at)
  // Some old writers did not save ownRanges. Their cursor may already
  // follow a new prompt. Only the switch itself proves an unused segment.
  if (end !== log.size()) return
  const marker = readLogEntries(log.file, at, end)[0]?.entry
  if (!marker || !isSwitchEntry(marker)) return
  if (file && pos && (fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0) >= pos) {
    const native = lastUuidIn(file, pos)
    if (native) segment.join = { native, shared: marker.uuid }
  }
  return marker.uuid
}

/** Copy the running segment's native transcript into the unified log.
 *  `onCopied`: entries reached the log (the other engines' sessions can be
 *  brought up to date). `accepts`: a newer native transcript is the segment's. */
export function startSegmentPump(
  ref: ConversationRef,
  onCopied?: () => void,
  index?: number,
  accepts?: (nativeId: string) => boolean | undefined,
): SegmentPump | null {
  const manifest = loadManifest(ref.dir)
  if (!manifest) return null
  const segment = index === undefined ? activeSegment(manifest) : manifest.segments[index]!
  // A fork or /clear shares a directory with other chats, including when
  // we return to it in a later segment. File order cannot prove ownership.
  // Only a live engine can identify a rotation away from the recorded ID.
  const shared = manifest.segments.some((s) => s.otherChats && s.settingsDir === segment.settingsDir)
  let saveTimer: ReturnType<typeof setTimeout> | null = null
  const save = () => {
    if (saveTimer) return
    saveTimer = setTimeout(() => {
      saveTimer = null
      try {
        saveManifest(manifest)
      } catch (err) {
        warnLog('Conversation: manifest save failed', { id: manifest.id, error: String(err) })
      }
    }, 200)
    saveTimer.unref?.()
  }
  const log = UnifiedLog.of(unifiedLogPath(ref))
  const legacy = !segment.join && manifest.segments[0] !== segment ? legacyMarker(segment, log) : undefined
  const joins = new Map<string, string>()
  for (const prior of manifest.segments) {
    const sameSession =
      prior.nativeId === segment.nativeId || (prior.nativeId && segment.previousNativeIds?.includes(prior.nativeId))
    if (sameSession && prior.settingsDir === segment.settingsDir && prior.join?.native)
      joins.set(prior.join.native, prior.join.shared)
    if (prior === segment) break
  }
  const pump = new SegmentPump({
    joinFor: (key) => {
      // If even the initial cursor is gone, the first new link out of a
      // resumed journal is ambiguous. Keep the intervening turns visible.
      if (legacy && !segment.join) {
        segment.join = { native: key, shared: legacy }
        joins.set(key, legacy)
      }
      return joins.get(key)
    },
    dir: slugDirOf(segment.settingsDir),
    log,
    from: segment.pump,
    since: segment.pump.file ? 0 : Date.parse(segment.startedAt) - 5_000,
    accepts: (id) => accepts?.(id) ?? (!shared || id === segment.nativeId),
    onProgress: (at) => {
      segment.pump = at
      save()
      onCopied?.()
    },
    onCopiedRange: (range) => {
      const ranges = (segment.ownRanges ??= [])
      const last = ranges.at(-1)
      if (last?.to === range.from) last.to = range.to
      else ranges.push(range)
    },
    onNativeId: (id) => {
      if (segment.nativeId === id) return
      if (segment.nativeId)
        segment.previousNativeIds = [...new Set([...(segment.previousNativeIds ?? []), segment.nativeId])]
      segment.nativeId = id
      saveManifest(manifest)
    },
    onStop: () => {
      if (saveTimer) clearTimeout(saveTimer)
      saveTimer = null
      saveManifest(manifest)
    },
  })
  pump.start()
  return pump
}

/** The running segment changed its model in place (resume and later switches
 *  use it). */
export function noteSegmentModel(ref: ConversationRef, model: string): void {
  const manifest = loadManifest(ref.dir)
  if (!manifest) return
  activeSegment(manifest).model = model
  saveManifest(manifest)
}

/** The effort an engine last ran on in this conversation (its latest segment
 *  that recorded one); null when it has not run here. */
export function engineEffortIn(manifest: ConversationManifest | null, engine: AgentEngineId): string | null {
  const segments = manifest?.segments ?? []
  for (let i = segments.length - 1; i >= 0; i--) {
    const segment = segments[i]!
    if (segment.engine === engine && segment.effort) return segment.effort
  }
  return null
}
