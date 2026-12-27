// `/clear` or a fork in a chat of several engines. The CLI goes on with a session
// of its own; the shared chat ends for it there, as a chat of one engine does.
// The session moves to the new chat, and the shared one stays in the history:
// opened again, its engine resumes the native session it had before the split.
import fs from 'node:fs'
import { archiveConversation } from '../conversation/segment-restore'
import { activeSegment, loadManifest, saveManifest } from '../conversation/manifest'
import { nativeTranscriptPath, transcriptPathOf } from '../conversation/native-paths'
import { warnLog } from '../logging'
import type { PtySession } from '../types/pty'
import { engineOrLegacy } from '../engine/engines'
import { engineDriver } from './engine-drivers'
import { rememberSubmissionIdentity } from './submission-receipts'

/** The session's engine runs `nativeId` now, started by `/clear` or a fork. Nothing
 *  happens in a chat of one engine. `projected`: Bridge writes the engine's
 *  transcripts and names the next one (followFixedTranscript). */
export function leaveSharedConversation(session: PtySession, nativeId: string, projected: boolean): void {
  const ref = session.conversation
  const manifest = ref && loadManifest(ref.dir)
  if (!ref || !manifest) return
  const segment = activeSegment(manifest)
  // Rows written before the split still belong to the shared log.
  session.segmentPump?.stop(true)
  session.segmentPump = undefined
  const before = segment.nativeId === nativeId ? segment.previousNativeIds?.pop() : undefined
  if (before) {
    // The copy found the new transcript before the engine reported it.
    const file = transcriptPathOf(segment.settingsDir, before)
    segment.nativeId = before
    segment.pump = { file, pos: fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0 }
  }
  segment.otherChats = true
  saveManifest(manifest)
  session.conversation = undefined
  if (session.launchConfig)
    session.launchConfig = { ...session.launchConfig, conversation: undefined, segmentStart: undefined }
  session.jsonlWatcher?.leaveSharedLog?.(session.settingsDir, nativeTranscriptPath(segment), projected)
  void archiveConversation(ref).catch((error: unknown) =>
    warnLog('Archiving the previous chat failed', { sessionId: session.id, error: String(error) }),
  )
}

/** The CLI's SessionStart hook names the native session it runs from now on. */
export function followReportedChat(session: PtySession, source: unknown, nativeId: unknown): void {
  if (typeof nativeId !== 'string' || !nativeId) return
  if (source === 'clear' || source === 'fork') leaveSharedConversation(session, nativeId, false)
  else if (session.conversation) rememberSubmissionIdentity(session, nativeId)
  // An inline /resume writes nothing to the resumed transcript; this hook is
  // the CLI's only report of the new identity.
  else if (source === 'resume') session.jsonlWatcher?.adoptResumedTranscript?.(nativeId)
}

/** The CLI writes a fork before reporting it. Copy only the journal the
 *  engine runs, even before the first split in this folder. On a cold open
 *  the manifest knows the original journal before the engine reports it. */
export function ownsNativeTranscript(session: PtySession, nativeId: string): boolean {
  const ref = session.conversation
  if (!ref) return false
  const running = engineDriver(engineOrLegacy(session.engine)).openedNativeId?.(session)
  if (running && running !== ref.id) return running === nativeId
  const manifest = loadManifest(ref.dir)
  if (!manifest?.segments.some((s) => s.otherChats && s.settingsDir === session.settingsDir)) return true
  const expected = activeSegment(manifest).nativeId
  return !expected || expected === nativeId
}
