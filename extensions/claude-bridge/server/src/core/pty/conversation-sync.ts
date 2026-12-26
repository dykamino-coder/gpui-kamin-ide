// Background sync of a multi-engine conversation (conversation/continuation.ts):
// while one engine runs the chat, the native sessions the other engines keep
// for it are brought up to the unified log, so switching back to one of them
// is an immediate continuation with nothing left to deliver.
//
// It runs after the running engine's entries settle (a quiet moment, whole
// turns only), one conversation step at a time, and only into sessions whose
// process is not running: never the running segment's own session, and a
// session that is still being stopped after a switch only once it has exited.
// No model turn is spent: a driver writes its session's store, it does not
// prompt the engine. A driver without the operation is skipped — what its
// session missed reaches it as a hidden block when the chat returns to it.

import { settlePositions } from '../conversation/moved-positions'
import { activeSegment, loadManifest, saveManifest } from '../conversation/manifest'
import { unifiedLogPath, type ConversationRef } from '../conversation/conversation-ref'
import { syncNative } from '../conversation/continuation'
import { overfilled } from '../conversation/held-context'
import { keptSessionLimit } from '../engine/native-capacity'
import { idleNativeSessions, nativeDeltaRows } from '../conversation/native-segments'
import { prepareSegmentDelivery } from '../conversation/prepare-delivery'
import { hasTurns, isTurnEntry } from '../conversation/turn-entries'
import { nativeSerialized, serialized } from '../conversation/write-queue'
import { allRows } from '../conversation/log-rows'
import { wholeTurns } from '../conversation/whole-turns'
import { UnifiedLog } from '../conversation/unified-log'
import { MediaUnavailable } from '../conversation/media'
import { legacyContextReceipts } from '../conversation/legacy-context'
import { warnLog } from '../logging'
import { lifecycleLog } from '../logging/lifecycle'
import { withWorkspaceAttachments, workspaceAttachments } from './conversation-media'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.conversation-sync')

/** Quiet time after the last copied entry before the sync runs (ms). */
export const SYNC_QUIET_MS = 2_000

const timers = new Map<string, ReturnType<typeof setTimeout>>()
const retries = new Map<string, number>()
// Settings directories of sessions a switch is still stopping: their native
// store has a writer until the process exits.
const retiring = new Map<string, Promise<void>>()

/** A switched-away session is stopping; its native store is busy until then. */
export function noteRetiring(settingsDir: string, stopped: Promise<void>): void {
  const done = stopped.catch(() => {})
  retiring.set(settingsDir, done)
  void done.then(() => {
    if (retiring.get(settingsDir) === done) retiring.delete(settingsDir)
  })
}

/** Resolves once no stopping process writes the native store of `settingsDir`. */
export function nativeStoreFree(settingsDir: string): Promise<void> {
  return retiring.get(settingsDir) ?? Promise.resolve()
}

// Conversations in an engine switch: until it commits, the session it starts
// is not the running segment yet, so the background must not take it for idle.
const held = new Map<string, number>()

/** Pause the conversation's background sync while a switch runs; the release
 *  schedules one for what arrived meanwhile. */
export function holdConversationSync(ref: ConversationRef): () => void {
  held.set(ref.id, (held.get(ref.id) ?? 0) + 1)
  let released = false
  return () => {
    if (released) return
    released = true
    const n = (held.get(ref.id) ?? 1) - 1
    if (n > 0) held.set(ref.id, n)
    else held.delete(ref.id)
    scheduleConversationSync(ref)
  }
}

/** Entries reached the conversation's log: sync the other engines' sessions
 *  once it is quiet. */
export function scheduleConversationSync(ref: ConversationRef, quietMs = SYNC_QUIET_MS): void {
  retries.delete(ref.id)
  armSync(ref, quietMs, true)
}

function armSync(ref: ConversationRef, quietMs: number, allowBatch = false): void {
  const prev = timers.get(ref.id)
  if (prev) clearTimeout(prev)
  const timer = setTimeout(() => {
    timers.delete(ref.id)
    void syncConversation(ref, allowBatch).catch((err) =>
      warnLog('Conversation: background sync failed', { id: ref.id, error: String(err) }),
    )
  }, quietMs)
  timer.unref?.()
  timers.set(ref.id, timer)
}

/** Bring every idle native session of the conversation up to the log. */
export function syncConversation(ref: ConversationRef, allowBatch = false): Promise<void> {
  return serialized(ref.id, async () => {
    if (held.has(ref.id)) return // the release schedules it again
    const manifest = loadManifest(ref.dir)
    if (!manifest) return
    // The driver registry loads every engine's launch code: read it here, not
    // when the transcript wiring that schedules this is loaded.
    const { engineDriver } = await import('./engine-drivers')
    const log = unifiedLogPath(ref)
    settlePositions(manifest, log)
    const running = activeSegment(manifest)
    const snapshotEnd = UnifiedLog.sizeOf(log)
    let retry = false
    let waitingForReply = false
    for (const { index, segment, from: initialFrom } of idleNativeSessions(manifest, snapshotEnd)) {
      const driver = withWorkspaceAttachments(engineDriver(segment.engine), async (file) => {
        // Resolve only on a cache miss. A resumed conversation can read media
        // through its current host without keeping a retired session alive.
        const { getAllSessions } = await import('./session-core')
        const session = getAllSessions().find((s) => s.conversation?.id === ref.id && s.state === 'running')
        if (!session) throw new Error('The workspace is disconnected')
        return workspaceAttachments(session)(file)
      })
      const continuation = driver.continuation
      if (!continuation?.sync) continue
      await nativeStoreFree(segment.settingsDir)
      const target = {
        engine: segment.engine,
        nativeId: segment.nativeId!,
        previousNativeIds: segment.previousNativeIds,
        settingsDir: segment.settingsDir,
        model: segment.model,
      }
      const source = {
        conversationId: manifest.id,
        engine: running.engine,
        model: running.model,
        engines: [...new Set(manifest.segments.map((s) => s.engine))],
        target: segment.engine,
        legacyContexts: legacyContextReceipts(manifest, log),
        messageFileRoots: [manifest.dir, ...manifest.segments.map((s) => s.settingsDir)],
      }
      let from = initialFrom
      try {
        // A session too full to go on in is not written any more: the switch
        // back starts a new one (switch-plan.ts).
        const capacity = await driver.nativeCapacity?.(segment.model)
        const limit = capacity ? keptSessionLimit(capacity) : null
        const estimate = continuation.budget?.estimate
        if (
          limit !== null &&
          estimate &&
          !segment.syncDelivery &&
          (await overfilled({ log, manifest, index, to: snapshotEnd, source, estimate }, limit))
        )
          continue
        while (from < snapshotEnd) {
          const to = Math.min(segment.syncDelivery?.to ?? snapshotEnd, snapshotEnd)
          const start = segment.syncDelivery?.from ?? from
          const all = await allRows(nativeDeltaRows(log, start, to, manifest, target))
          const items = wholeTurns(all)
          const through = items.length === all.length ? to : (items.at(-1)?.end ?? from)
          if (items.length === 0) {
            if (through > from) {
              segment.syncedTo = through
              segment.syncDelivery = null
              saveManifest(manifest)
              from = through
              continue
            }
            break
          }
          // A switch marker and the next user prompt can arrive seconds apart.
          // Keep the cursor untouched until the reply, a switch, or one final
          // quiet flush. Never delay an explicit sync or a saved delivery cut.
          if (
            allowBatch &&
            continuation.batchUntilReply &&
            !segment.syncDelivery &&
            hasTurns(items) &&
            !items.some(({ entry }) => entry.type === 'assistant' && isTurnEntry(entry))
          ) {
            waitingForReply = true
            break
          }
          const delivery = prepareSegmentDelivery(segment, target, items, source, undefined, () =>
            saveManifest(manifest),
          )
          // Only the session's own late entries since: nothing to write.
          const outcome =
            hasTurns(delivery.items) || delivery.earlier
              ? await nativeSerialized(target, () =>
                  syncNative(continuation, target, delivery.items, {
                    conversationId: manifest.id,
                    conversationDir: manifest.dir,
                    log,
                    ...(delivery.earlier ? { earlier: delivery.earlier } : {}),
                  }),
                )
              : ({ kind: 'delivered' } as const)
          if (outcome.kind === 'delivered') {
            segment.syncedTo = through
            segment.syncDelivery = null
            segment.syncFallback = null
          } else {
            if (segment.syncFallback !== outcome.reason)
              warnLog('Conversation: native session not synced', {
                id: manifest.id,
                engine: segment.engine,
                reason: outcome.reason,
                ...(outcome.detail ? { error: outcome.detail } : {}),
              })
            segment.syncFallback = outcome.reason
          }
          lifecycleLog('native_sync', {
            conversationId: manifest.id,
            engine: segment.engine,
            delivery: outcome.kind === 'delivered' ? 'native' : 'block',
            ...(outcome.kind === 'fallback' ? { fallback: outcome.reason } : {}),
            entries: items.length,
          })
          saveManifest(manifest)
          if (outcome.kind !== 'delivered' || through <= from) break
          from = through
        }
      } catch (error) {
        if (!(error instanceof MediaUnavailable)) throw error
        // One target's unavailable media must not starve another target, or
        // require a new user message to recover. Retain the persisted cut.
        retry = true
        warnLog('Conversation: media delivery deferred', { id: ref.id, engine: segment.engine, error: String(error) })
      }
    }
    if (retry && !timers.has(ref.id)) {
      const attempt = Math.min(4, (retries.get(ref.id) ?? 0) + 1)
      retries.set(ref.id, attempt)
      armSync(ref, Math.min(30_000, SYNC_QUIET_MS * 2 ** (attempt - 1)))
    } else if (!retry) {
      retries.delete(ref.id)
      if (waitingForReply && !timers.has(ref.id)) armSync(ref, 30_000)
    }
  })
}

/** Tests: drop pending timers. */
export function resetConversationSyncForTests(): void {
  for (const t of timers.values()) clearTimeout(t)
  timers.clear()
  retries.clear()
  retiring.clear()
  held.clear()
}
