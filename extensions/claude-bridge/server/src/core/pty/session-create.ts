// Starting a session: admission, the conversation it opens, its engine's launch.
import { randomUUID } from 'crypto'
import fs from 'fs'
import type { WebSocket as WS } from 'ws'
import type { PtySession, SessionConfig } from '../types/pty'
import { warnLog } from '../logging'
import { present } from '../utils/file-state'
import { nativeSerialized } from '../conversation/write-queue'
import { healOverfilled } from '../conversation/segment-heal'
import { restartSegmentFresh } from '../conversation/segment-restore'
import { retryNativeDelivery } from '../conversation/switch-tail'
import { engineEnabled, EngineDisabledError } from '../engine/engine-enablement'
import { continueHookNotices } from '../hooks/hook-notices'
import { followCompactLinks, loadCompactLinks, recordCompactLink } from './compact-links'
import { assertNotBeingDeleted, holdOpening } from './conversation-gate'
import { preparationWorkspaceAttachments, withWorkspaceAttachments } from './conversation-media'
import { engineDriver } from './engine-drivers'
import { EngineConfigurationError, EngineResumeUnsupportedError } from './engine-driver'
import { SessionAdmission } from './session-admission'
import { assertConversationAvailable, waitForHandover, withConversationOwner } from './session-conversation-owner'
import { isDisposableUnattached } from './session-disposable'
import { makeRoomForOneMore } from './session-hibernation'
import type { SessionOpening } from './session-opening'
import { placeConversation, sessionPlacement } from './session-placement'
import { refreshMissedPlugins } from '../sync/refresh-configurations'
import { launchWithPlugins } from './session-plugin-change'
import { registerStartingSession } from './session-registration'
import { countUserSessions, sessions } from './session-registry'
import { startupStep, withSessionStartup } from './session-startup'
import { destroySession, finalizeSessionTeardown } from './session-teardown'

// Global backstop across ALL users. Core admission also enforces the per-token
// cap across cold create and resume. N users could otherwise
// multiply PTY processes + proxy ports + fs watchers + undici pools until the
// box ran out of PIDs / file descriptors. Generous so it only trips under
// genuine overload, never in normal single-user desktop use. Overridable.
const GLOBAL_MAX_SESSIONS = Number(process.env.BRIDGE_MAX_SESSIONS) || 200
const admission = new SessionAdmission(
  () => sessions.size,
  countUserSessions,
  GLOBAL_MAX_SESSIONS,
  undefined,
  reclaimUnattachedSessions,
)

/** Ends the token's detached sessions that carry no conversation (see
 *  SessionAdmission, isDisposableUnattached); destroySession leaves
 *  `running` synchronously. */
function reclaimUnattachedSessions(tokenId: string): number {
  let reclaimed = 0
  for (const s of [...sessions.values()]) {
    if (s.tokenId !== tokenId || s.state !== 'running' || !s.detachGraceTimer || !isDisposableUnattached(s)) continue
    destroySession(s.id, 'unattached_reclaim')
    reclaimed++
  }
  return reclaimed
}

export async function createSession(
  ws: WS,
  userName: string,
  tokenId: string,
  config: SessionConfig = {},
  signal?: AbortSignal,
  shown?: SessionOpening,
): Promise<PtySession> {
  const opened = config.resumeConversationId ? holdOpening(tokenId, config.resumeConversationId) : undefined
  // An engine switch starts the chat's next session beside the one it replaces:
  // the chat keeps its place instead of asking for a second one.
  const predecessor = config.replaces
  const replacing = !!predecessor && predecessor.tokenId === tokenId && sessions.get(predecessor.id) === predecessor
  let release: (() => void) | undefined
  let registered: PtySession | undefined
  // The opening mark is held from here: a refused admission takes it back too.
  try {
    signal?.throwIfAborted()
    return await withSessionStartup(signal, (scoped) =>
      createAdmittedSession(
        ws,
        userName,
        tokenId,
        config,
        () => {
          release = admission.reserve(tokenId, replacing)
          // Only the conversation's owner reserves capacity or evicts an idle CLI.
          if (!config.isSubAgent) makeRoomForOneMore()
        },
        (session) => {
          registered = session
          release?.()
        },
        scoped,
        shown,
      ),
    )
  } catch (error) {
    if (registered) destroySession(registered.id, 'startup_failed')
    throw error
  } finally {
    release?.()
    opened?.()
  }
}

async function createAdmittedSession(
  ws: WS,
  userName: string,
  tokenId: string,
  config: SessionConfig,
  admit: () => void,
  registered: (session: PtySession) => void,
  signal?: AbortSignal,
  opening?: SessionOpening,
): Promise<PtySession> {
  await startupStep(signal, 'Loading conversation links', loadCompactLinks)
  signal?.throwIfAborted()
  const names = [config.resumeConversationId, config.conversation?.id].filter((id): id is string => !!id)
  if (names.length) await waitForHandover(tokenId, names, signal, config)
  assertConversationAvailable(sessions.values(), tokenId, names, config.replaces)
  const sessionId = randomUUID()
  // The joining engine's start set waits with the chat's held summary.
  if (config.replaces) continueHookNotices(sessionId, config.replaces.id)
  const placed = await placeConversation(tokenId, sessionId, config, signal)
  const { requestedResumeId, manifest, current, resumeId, engine } = placed
  let { settingsDir, resumeNotFound, settingsDirSource } = placed
  return withConversationOwner(
    () => sessions.values(),
    tokenId,
    [
      resumeNotFound ? undefined : requestedResumeId,
      resumeId,
      manifest?.id,
      current?.nativeId ?? undefined,
      config.conversation?.id,
    ],
    config,
    signal,
    async () => {
      admit()
      // The opening shows the chat now: its history comes from the file the
      // session's watcher will tail, while preparation and the engine start go on.
      if (opening && !config.segmentStart) {
        opening.placed(sessionPlacement(sessionId, placed))
      }
      if (manifest && current) {
        let segment = current
        if (!engineEnabled(segment.engine)) throw new EngineDisabledError(segment.engine)
        config.conversation = { id: manifest.id, dir: manifest.dir }
        // The segment's engine readies its native transcript; one that is gone
        // continues in a new session that gets the whole conversation.
        // Through the session's write queue: a write into it never meets the repair.
        const continuationDriver = withWorkspaceAttachments(
          engineDriver(segment.engine),
          preparationWorkspaceAttachments(ws),
        )
        const prepare = continuationDriver.prepareSegmentResume
        const ready = (nativeId: string) =>
          startupStep(signal, 'Preparing conversation segment', () =>
            nativeSerialized({ engine: segment.engine, nativeId }, () => {
              signal?.throwIfAborted()
              return prepare!(segment, config)
            }),
          )
        if (segment.nativeId && prepare && !(await ready(segment.nativeId)))
          segment = await startupStep(signal, 'Restarting conversation segment', () => restartSegmentFresh(manifest))
        else
          segment = await startupStep(signal, 'Checking conversation size', () =>
            healOverfilled(manifest, continuationDriver),
          )
        await startupStep(signal, 'Restoring conversation delivery', () =>
          retryNativeDelivery(manifest, continuationDriver.continuation),
        )
        settingsDir = segment.settingsDir
        fs.mkdirSync(settingsDir, { recursive: true })
        config.resumeConversationId = segment.nativeId ?? undefined
        if (!segment.nativeId && !config.model && segment.model) config.model = segment.model
        resumeNotFound = false
        settingsDirSource = 'reuse'
      }

      if (!engineEnabled(engine)) throw new EngineDisabledError(engine)
      const driver = engineDriver(engine)
      // An engine without native resume is never handed a native id to continue:
      // an empty chat under the old id would look like a lost conversation.
      if (config.resumeConversationId && driver.resume === 'unsupported') throw new EngineResumeUnsupportedError(engine)
      if (config.resumeConversationId && !manifest)
        await startupStep(signal, 'Preparing native resume', () =>
          driver.prepareNativeResume?.(settingsDir, config.resumeConversationId!),
        )
      // The id the chain led to may be one a deletion is removing.
      if (config.resumeConversationId) assertNotBeingDeleted(tokenId, config.resumeConversationId)
      // A legacy host may still report a failed upload. No driver may start
      // with stale hooks. A live attachment has its own gate for the next turn.
      if (opening) await startupStep(signal, 'Waiting for client configuration', () => opening.ready())
      signal?.throwIfAborted()
      if (config.hookSyncFailed)
        throw new EngineConfigurationError('Configuration snapshot synchronization failed. Retry workspace sync.')

      return startupStep(signal, 'Starting session engine', () =>
        launchWithPlugins(driver, {
          ws,
          userName,
          tokenId,
          config,
          sessionId,
          settingsDir,
          settingsDirSource,
          // Every branch above that adopts an existing folder (found, reused, a
          // segment's) has it on disk by now; a new session's folder does not exist yet.
          ownsSettingsDir: !present(settingsDir),
          requestedResumeId,
          resumeNotFound,
          manifest,
          signal,
          host: {
            register: (session) => {
              registerStartingSession(
                sessions,
                session,
                config,
                driver.id,
                requestedResumeId,
                resumeNotFound,
                registered,
                signal,
              )
            },
            finalizeExit: (id, exitCode) => finalizeSessionTeardown(id, 'pty-exit', exitCode),
            recordCompactLink,
            followCompactLinks,
            cleanupSessionDir,
          },
        }).then(refreshMissedPlugins),
      )
    },
  )
}

function cleanupSessionDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch (err) {
    warnLog('Failed to cleanup session dir', { dir, error: String(err) })
  }
}
