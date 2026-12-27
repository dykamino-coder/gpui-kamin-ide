// Native sessions that were lost, cleaned up or have to be kept.

import fs from 'node:fs'
import { handoffFromLog } from '../engine/digest-handoff'
import { nativeTranscriptPath, projectsDir, transcriptPathOf } from './native-paths'
import { archiveTranscript, restoreArchivedTranscript } from '../pty/transcript-archive'
import { warnLog } from '../logging'
import {
  activeSegment,
  manifestLayout,
  saveManifest,
  type ConversationManifest,
  type ConversationSegment,
} from './manifest'
import { wholeLinesEnd } from './log-read'
import { type ConversationRef, unifiedLogPath } from './conversation-ref'

/** The active segment lost its native session (codex no longer has the
 *  thread; the Claude transcript is gone and has no archived copy): it
 *  continues in a new one, which gets the whole conversation again. */
export async function restartSegmentFresh(manifest: ConversationManifest): Promise<ConversationSegment> {
  const segment = activeSegment(manifest)
  warnLog('Conversation: native session of the segment lost, starting a new one', {
    id: manifest.id,
    engine: segment.engine,
    nativeId: segment.nativeId,
  })
  const previous = manifest.segments[manifest.active - 1] ?? segment
  // The new session gets the log up to here; anything later reaches it after.
  segment.syncedTo = wholeLinesEnd(unifiedLogPath(manifest))
  const handoff = await handoffFromLog(unifiedLogPath(manifest), {
    conversationId: manifest.id,
    messageFileRoots: [manifest.dir, ...manifest.segments.map((s) => s.settingsDir)],
    engine: previous.engine,
    model: previous.model,
    engines: [...new Set(manifest.segments.map((s) => s.engine))],
    target: segment.engine,
  })
  segment.nativeId = null
  segment.previousNativeIds = undefined
  segment.ownRanges = undefined
  segment.syncDelivery = null
  segment.pump = { file: null, pos: 0 }
  segment.startedAt = new Date().toISOString()
  segment.pendingContext = handoff?.text ?? null
  segment.contextBytes = handoff ? Buffer.byteLength(handoff.text) : 0
  saveManifest(manifest)
  return segment
}

/** Resume of a segment whose Claude transcript the CLI's cleanup swept: put
 *  back the archived copy (INC-2026-0054). False when there is none. */
export async function ensureSegmentTranscript(segment: ConversationSegment): Promise<boolean> {
  const file = nativeTranscriptPath(segment)
  if (!file) return false
  if (fs.existsSync(file)) return true
  return (await restoreArchivedTranscript(projectsDir(), segment.nativeId!)) !== null
}

/** Archive each resumed transcript once unless its source changes (INC-2026-0054). */
export async function archiveConversation(ref: ConversationRef): Promise<void> {
  await archiveTranscript(unifiedLogPath(ref), ref.id, ref.dir)
  const lastDir = new Map<string, string>()
  for (const { nativeId, settingsDir } of manifestLayout(ref.dir)?.segments ?? []) {
    if (!nativeId || lastDir.get(nativeId) === settingsDir) continue
    lastDir.set(nativeId, settingsDir)
    await archiveTranscript(transcriptPathOf(settingsDir, nativeId), nativeId, settingsDir)
  }
}
