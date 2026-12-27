// The history that goes hidden with the next user turn, until it is delivered.

import path from 'node:path'
import { activeSegment, loadManifest, saveManifest } from './manifest'
import type { ConversationRef } from './conversation-ref'

export function pendingNativeDelivery(ref: ConversationRef): boolean {
  const manifest = loadManifest(ref.dir)
  return !!(manifest && activeSegment(manifest).nativeDelivery)
}

/** Hidden context for the active segment's next user turn (the history a new
 *  native session starts with). Taken once; null when there is none. */
export function takeTurnContext(ref: ConversationRef): string | null {
  const text = peekTurnContext(ref)
  if (text) acknowledgeTurnContext(ref, text)
  return text
}

/** Read without consuming: a queued or refused message has not used history.
 *  When `submissionId` is supplied, bind the pending context to that ID on disk
 *  so a retry after disconnect/restart resends the exact same package. */
export function peekTurnContext(ref: ConversationRef, submissionId?: string): string | null {
  const manifest = loadManifest(ref.dir)
  if (!manifest) return null
  const segment = activeSegment(manifest)
  const text = segment.pendingContext ?? null
  if (!text) return null
  if (submissionId) {
    const key = path.resolve(ref.dir)
    const bound = segment.pendingContextSubmissionId
    // One message carries the history at a time: another one prepared before
    // it is accepted or released goes without. A binding from before a
    // restart has no live message here, so a new one takes it over.
    if (bound && bound !== submissionId && carriers.get(key) === bound) return null
    carriers.set(key, submissionId)
    if (bound !== submissionId) {
      segment.pendingContextSubmissionId = submissionId
      saveManifest(manifest)
    }
  }
  return text
}

/** The message carrying each conversation's pending history in this process. */
const carriers = new Map<string, string>()

/** The message that carried this context left the conversation: the next one carries it again.
 *  A handoff that waits already is newer and holds the whole conversation. False: no log to keep it. */
export function returnTurnContext(ref: ConversationRef, text: string): boolean {
  const manifest = loadManifest(ref.dir)
  if (!manifest) return false
  const segment = activeSegment(manifest)
  if (segment.pendingContext) return true
  segment.pendingContext = text
  segment.pendingContextSubmissionId = null
  saveManifest(manifest)
  return true
}

/** Unbind a cancelled/dropped submission without discarding the pending context. */
export function releaseTurnContext(ref: ConversationRef, submissionId: string): void {
  const key = path.resolve(ref.dir)
  if (carriers.get(key) === submissionId) carriers.delete(key)
  const manifest = loadManifest(ref.dir)
  if (!manifest) return
  const segment = activeSegment(manifest)
  if (segment.pendingContextSubmissionId !== submissionId) return
  segment.pendingContextSubmissionId = null
  saveManifest(manifest)
}

/** Commit only the context actually delivered, never a newer handoff.
 *  Whichever submission actually delivers this exact pending context clears it
 *  (even if an earlier submission ended as `uncertain` or was lost on restart). */
export function acknowledgeTurnContext(ref: ConversationRef, text: string): void {
  const manifest = loadManifest(ref.dir)
  if (!manifest) return
  const segment = activeSegment(manifest)
  if (segment.pendingContext !== text) return
  carriers.delete(path.resolve(ref.dir))
  segment.pendingContext = null
  segment.pendingContextSubmissionId = null
  if (segment.syncDelivery) segment.syncedTo = segment.syncDelivery.to
  segment.syncDelivery = null
  saveManifest(manifest)
}
