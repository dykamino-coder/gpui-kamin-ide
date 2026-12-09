import { replaySubmissionReceipts } from './submission-receipts'
// ============================================================================
// Session manager core — places, registers and tears down agent sessions.
// Each engine's driver starts its own (engine-driver.ts, engine-drivers.ts).
// ============================================================================

import { startMcpTaskDelivery } from './mcp-tasks'
import { randomUUID } from 'crypto'
import fs from 'fs'
import { ResumeNotFoundError } from './session-resume-not-found'
import os from 'os'
import path from 'path'
import type { WebSocket as WS } from 'ws'
import type { PtySession, SessionConfig } from './types'
import { eventBus } from '../events/bus'
import { makeRoomForOneMore } from './session-hibernation'
import { debugLog, warnLog, infoLog } from '../logging'
import { VirtualPty } from '../codex/virtual-pty'
import { forgetDigest } from '../engine/transcript-digest'
import { slugDirOf, transcriptPathOf } from '../conversation/native-paths'
import { purgePromptHistory, removeNativeTraces } from './conversation-traces'
import { forgetModelSwitchNotes } from './model-switch-note'
import { ConversationDeletionError } from './deletion-error'
import { lifecycleLog, type DestroyReason } from '../logging/lifecycle'
import { transcriptEngine } from './transcript-engine'
import { engineDriver, engineDrivers } from './engine-drivers'
import { preparationWorkspaceAttachments, withWorkspaceAttachments } from './conversation-media'
import { EngineResumeUnsupportedError } from './engine-driver'
import {
  activeSegment,
  loadManifest,
  manifestLayout,
  saveManifest,
  type ConversationManifest,
} from '../conversation/manifest'
import { nativeSerialized } from '../conversation/continuation'
import {
  archiveConversation,
  commitSwitch,
  deleteConversationFiles,
  discardSeeded,
  nativeTranscriptPath,
  planSwitch,
  restartSegmentFresh,
  resumeLostInPlan,
  deliverOpened,
  deliverSwitchTail,
  refreshSwitchContext,
  publishHistoryBoundary,
  retryNativeDelivery,
  switchTailHasTurns,
  startSegmentPump,
  unifiedLogPath,
} from '../conversation/conversation'
import { holdConversationSync, nativeStoreFree, noteRetiring } from './conversation-sync'
import type { AgentEngineId } from '../../shared/agent-events'
import { engineOrLegacy, UnknownEngineError } from '../engine/engines'
import { engineEnabled, EngineDisabledError } from '../engine/engine-enablement'
import {
  sendToClient,
  publishSessionTitle,
  resendSessionTitle,
  writeInputToSession,
  submitTextToSession,
  resizeSessionTerminal,
  clearInputThrottle,
  closeTerminalQueue,
} from './session-io'
import { closeTerminalCommands } from './terminal-command-receipts'
import { clearSessionInputState, notifySessionAttachmentChanged } from './session-input-coordinator'
import { carrySessionTitle, recallConversationTitle } from './session-title'
import { deriveSessionTitleAsync } from './session-rename'
import { clearSession as clearHookSession, cancelSessionLocalExecs } from '../hooks'
import { resendSessionUsage } from './session-statusline'
import { forgetEffortChange } from './effort-note'
import { forgetInstructionsUpdate } from './instruction-note'
import { forgetUserStatusLine } from './user-statusline'
import { forgetLiveModelSwitch, recordRestartModelSwitch } from './model-switch-record'
import { SESSIONS_BASE, sanitizeDirName } from './session-settings'
import { archiveTranscriptForSession, dropArchivedTranscript, readArchiveMeta } from './transcript-archive'
import { forgetModelSelection, rememberModelSelection } from './model-selection'
import { forgetEffortSelection, rememberEffortSelection } from './effort-selection'
import { findOrRecreateSettingsDir, xbasename, resolveNewestInChain } from './session-resume-helpers'
import {
  pendingMcpCalls,
  sendMcpCall as sendMcpCallToSession,
  rejectAllPending,
  rejectPendingForSession,
  resendUndeliveredMcpCalls,
} from './session-mcp-call'
import { SessionAdmission } from './session-admission'
import { isDisposableUnattached } from './session-disposable'
import { RestartFailedError } from './session-restart-error'
import { closeToolNotificationStream } from './mcp-tool-notify'
import { sessionCliControl } from './session-cli-control'
import type { CarriedSubmission } from './cli-submissions'
import { conversationIdentityStamp } from './session-conversation-identity'
import { forgetSwitchTurn, settleSwitchTurn } from './switch-turn'
import { UnifiedLog } from '../conversation/unified-log'
import { holdSessionPublication } from './session-publication'
import {
  abandonHookSummary,
  clearHookNotices,
  continueHookNotices,
  flushHookNotices,
  holdHookSummary,
  releaseHookSummary,
} from '../hooks/hook-notices'
import {
  startBridgeSessionEnd,
  sessionClosing,
  completeSessionEnd,
  isProcessContinuityStop,
  rememberSessionHooks,
  keepSessionHooks,
  forgetSessionHooks,
} from '../hooks/session-end'

// Re-export the per-session MCP-call helpers so callers that historically
// imported them from session-core/session-manager keep working.
export { handleMcpResponse, handleMcpDenied } from './session-mcp-call'

// Re-export `sendToClient` for other modules in this package that pulled it
// from session-manager historically.
export { sendToClient }

// ---------------------------------------------------------------------------
// State (shared across this package)
// ---------------------------------------------------------------------------

export const sessions = new Map<string, PtySession>()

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

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Create a new session bound to a WebSocket client: the core places it, the
 * engine's driver starts it.
 */
/** Where an opening session will be, before its engine starts. */
export interface SessionPlacement {
  sessionId: string
  engine: AgentEngineId
  /** The file the session's watcher tails; null for a chat without history. */
  transcript: string | null
  /** A multi-engine conversation shows its unified log. */
  conversation: boolean
  resumeNotFound: boolean
}

/** A caller that shows the chat before its CLI runs (session-ws, a
 *  `configPending` resume): told where the session is as soon as that is known,
 *  and the engine starts only after `ready` settles. */
export interface SessionOpening {
  placed(placement: SessionPlacement): void
  ready(): Promise<void>
}

export async function createSession(
  ws: WS,
  userName: string,
  tokenId: string,
  config: SessionConfig = {},
  signal?: AbortSignal,
  shown?: SessionOpening,
): Promise<PtySession> {
  // Opening and deleting one conversation exclude each other for their whole
  // duration (deleteSessionByConversationId awaits engines' native cleanup).
  const opening = config.resumeConversationId ? conversationKey(tokenId, config.resumeConversationId) : undefined
  if (opening && deletingConversations.has(opening)) throw new Error(CONVERSATION_BEING_DELETED)
  if (opening) openingConversations.set(opening, (openingConversations.get(opening) ?? 0) + 1)
  // An engine switch starts the chat's next session beside the one it replaces:
  // the chat keeps its place instead of asking for a second one.
  const predecessor = config.replaces
  const replacing = !!predecessor && predecessor.tokenId === tokenId && sessions.get(predecessor.id) === predecessor
  let release: (() => void) | undefined
  let registered: PtySession | undefined
  // The opening mark is held from here: a refused admission takes it back too.
  try {
    release = admission.reserve(tokenId, replacing)
    // Over the running-CLI bound: the least recently used idle chat sleeps
    // first. Only for an admitted start: a refused one costs nobody their CLI.
    if (!config.isSubAgent) makeRoomForOneMore()
    signal?.throwIfAborted()
    return await createAdmittedSession(
      ws,
      userName,
      tokenId,
      config,
      (session) => {
        registered = session
        release?.()
      },
      signal,
      shown,
    )
  } catch (error) {
    if (registered) destroySession(registered.id, 'startup_failed')
    throw error
  } finally {
    release?.()
    if (opening) {
      const left = (openingConversations.get(opening) ?? 1) - 1
      if (left > 0) openingConversations.set(opening, left)
      else openingConversations.delete(opening)
    }
  }
}

const CONVERSATION_BEING_DELETED = 'This conversation is being deleted.'
const conversationKey = (tokenId: string, id: string) => `${tokenId}\0${id}`
/** Conversations whose deletion runs, by token and id (logical and native). */
const deletingConversations = new Set<string>()
/** Conversations a createSession is opening (until it returns), with a count. */
const openingConversations = new Map<string, number>()
/** Whether a createSession is opening this conversation right now. */
export function isConversationOpening(tokenId: string, conversationId: string): boolean {
  return openingConversations.has(conversationKey(tokenId, conversationId))
}

async function createAdmittedSession(
  ws: WS,
  userName: string,
  tokenId: string,
  config: SessionConfig,
  registered: (session: PtySession) => void,
  signal?: AbortSignal,
  opening?: SessionOpening,
): Promise<PtySession> {
  const sessionId = randomUUID()
  // The joining engine's start set waits with the chat's held summary.
  if (config.replaces) continueHookNotices(sessionId, config.replaces.id)
  // INC-2026-0070: the identity the client asked for, before chain-following
  // or a not-found fallback rewrites config.resumeConversationId.
  const requestedResumeId = config.resumeConversationId

  // Клиент мог принести УСТАРЕВШИЙ conversationId (авто-compact сменил файл,
  // пока клиент был отключён — уведомление ушло в закрытый сокет). Резюм
  // старого id воскрешал скомпакченный файл, и чат «откатывался». Идём по
  // персист-цепочке компактов до свежайшего id.
  if (config.resumeConversationId) {
    const tip = followCompactLinks(config.resumeConversationId)
    if (tip !== config.resumeConversationId) {
      infoLog('Resume: following compact chain', { requested: config.resumeConversationId, tip })
      config.resumeConversationId = tip
    }
  }

  // Reuse existing settingsDir when restarting (model/effort change with --resume).
  // This preserves the same project slug so Claude CLI can find the JSONL file.
  let settingsDir: string
  let resumeNotFound = false
  let settingsDirSource: 'found' | 'fresh' | 'fresh_not_found' | 'reuse' = 'fresh'
  if (config.reuseSettingsDir) {
    settingsDir = config.reuseSettingsDir
    settingsDirSource = 'reuse'
  } else if (config.resumeConversationId) {
    // Resume from UI: find or recreate the settingsDir whose slug matches
    // the one in ~/.claude/projects/ containing <conversationId>.jsonl.
    const found = await findOrRecreateSettingsDir(config.resumeConversationId, tokenId)
    if (found) {
      settingsDir = found
      settingsDirSource = 'found'
      debugLog('Resume: using settingsDir for conversationId', {
        settingsDir,
        conversationId: config.resumeConversationId,
      })
    } else {
      if (config.noSpawnOnNotFound) throw new ResumeNotFoundError()
      // Legacy clients require a fresh session response.
      // The conversation JSONL exists in NO slug dir — it's gone (expired /
      // deleted / never on this server / different machine). Passing
      // `--resume <id>` here makes the CLI exit code 1 ("No conversation found"),
      // the client reconnects and re-resumes the SAME ghost id, and it blinks
      // forever (Reconnecting…). Start a FRESH session instead: drop the resume
      // so no `--resume` is passed. The new session mints a new conversationId,
      // the JSONL watcher reports it via `session:conversation-id`, and the
      // client adopts it — the loop can't recur.
      const folderSuffix = config.cwd ? '-' + sanitizeDirName(config.cwd) : ''
      settingsDir = path.join(SESSIONS_BASE, tokenId + folderSuffix, sessionId)
      warnLog('Resume: conversation not found anywhere — starting a FRESH session', {
        conversationId: config.resumeConversationId,
      })
      config.resumeConversationId = undefined
      resumeNotFound = true
      settingsDirSource = 'fresh_not_found'
    }
  } else {
    // Each session gets its own unique directory to avoid JSONL cross-talk.
    const folderSuffix = config.cwd ? '-' + sanitizeDirName(config.cwd) : ''
    settingsDir = path.join(SESSIONS_BASE, tokenId + folderSuffix, sessionId)
  }

  // Финальная страховка резюма: даже с целой картой compact-links выбранный id
  // мог отстать от реального tip цепочки (watcher остановлен до смерти CLI,
  // гонка записи карты, двойной писатель). CLI с отставшим id форкает файл от
  // старой точки — «после перезагрузки пропал кусок чата и консоли». Резюмим
  // самый свежий файл цепочки — ровно тот, что будет тейлить watcher.
  if (config.resumeConversationId) {
    const newest = await resolveNewestInChain(settingsDir, config.resumeConversationId)
    if (newest && newest !== config.resumeConversationId) {
      infoLog('Resume: newer file in chain — resuming tip', { requested: config.resumeConversationId, tip: newest })
      recordCompactLink(config.resumeConversationId, newest) // самолечение карты
      config.resumeConversationId = newest
    }
  }

  // A conversation that spans engines (conversation/manifest.ts): the client
  // holds the logical id, whose settings directory has the manifest. The
  // engine runs the active segment, in that segment's own directory.
  // An engine switch starts the new segment's session before the
  // conversation moves to it: its own fresh directory, no manifest lookup.
  const manifest = config.segmentStart
    ? null
    : config.conversation
      ? loadManifest(config.conversation.dir)
      : config.resumeConversationId
        ? loadManifest(settingsDir)
        : null
  // The opening shows the chat now: its history comes from the file the
  // session's watcher will tail, while preparation and the engine start go on.
  if (opening && !config.segmentStart) {
    const resumeId = config.resumeConversationId
    opening.placed({
      sessionId,
      engine:
        (manifest ? activeSegment(manifest).engine : null) ??
        (resumeId ? resumedEngine(settingsDir, resumeId) : null) ??
        engineOrLegacy(config.engine),
      transcript: manifest
        ? unifiedLogPath({ id: manifest.id, dir: manifest.dir })
        : resumeId
          ? transcriptPathOf(settingsDir, resumeId)
          : null,
      conversation: !!manifest,
      resumeNotFound,
    })
  }
  if (config.segmentStart) {
    settingsDir = config.segmentStart.settingsDir
    fs.mkdirSync(settingsDir, { recursive: true })
    config.resumeConversationId = config.segmentStart.resume
    resumeNotFound = false
    settingsDirSource = config.segmentStart.resume ? 'reuse' : 'fresh'
  }
  if (manifest) {
    let segment = activeSegment(manifest)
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
      nativeSerialized({ engine: segment.engine, nativeId }, () => prepare!(segment, config))
    if (segment.nativeId && prepare && !(await ready(segment.nativeId))) segment = await restartSegmentFresh(manifest)
    await retryNativeDelivery(manifest, continuationDriver.continuation)
    settingsDir = segment.settingsDir
    fs.mkdirSync(settingsDir, { recursive: true })
    config.resumeConversationId = segment.nativeId ?? undefined
    config.engine = segment.engine
    if (!segment.nativeId && !config.model && segment.model) config.model = segment.model
    resumeNotFound = false
    settingsDirSource = 'reuse'
  }

  // A chat keeps its engine for life: an existing transcript decides, the
  // client's hint only applies to a conversation this server does not have.
  // A multi-engine conversation runs the engine of its active segment (the
  // manifest refused an engine this server does not run when it was read).
  const engine: AgentEngineId =
    (manifest ? activeSegment(manifest).engine : null) ??
    (config.resumeConversationId ? resumedEngine(settingsDir, config.resumeConversationId) : null) ??
    engineOrLegacy(config.engine)
  if (!engineEnabled(engine)) throw new EngineDisabledError(engine)
  const driver = engineDriver(engine)
  // An engine without native resume is never handed a native id to continue:
  // an empty chat under the old id would look like a lost conversation.
  if (config.resumeConversationId && driver.resume === 'unsupported') throw new EngineResumeUnsupportedError(engine)
  if (config.resumeConversationId && !manifest)
    await driver.prepareNativeResume?.(settingsDir, config.resumeConversationId)
  // The id the chain led to may be one a deletion is removing.
  if (config.resumeConversationId && deletingConversations.has(conversationKey(tokenId, config.resumeConversationId)))
    throw new Error(CONVERSATION_BEING_DELETED)
  // A Codex/Antigravity CLI reads its hooks at start: they are on the server
  // only once the client's upload finished.
  if (opening) await opening.ready()
  signal?.throwIfAborted()

  return driver.launch({
    ws,
    userName,
    tokenId,
    config,
    sessionId,
    settingsDir,
    settingsDirSource,
    // Every branch above that adopts an existing folder (found, reused, a
    // segment's) has it on disk by now; a new session's folder does not exist yet.
    ownsSettingsDir: !fs.existsSync(settingsDir),
    requestedResumeId,
    resumeNotFound,
    manifest,
    signal,
    host: {
      register: (session) => {
        // The core names the engine of every session it registers: a driver
        // never leaves it unset to be read as Claude later.
        session.engine = driver.id
        sessions.set(session.id, session)
        startMcpTaskDelivery(() => [...sessions.values()])
        registered(session)
        flushHookNotices(session)
        // A new session of a known conversation (its CLI was killed or
        // restarted) keeps the conversation's title until a newer one comes.
        const title = recallConversationTitle(session, [requestedResumeId, config.resumeConversationId])
        if (title) publishSessionTitle(session, title.title, title.source)
      },
      finalizeExit: (id, exitCode) => finalizeSessionTeardown(id, 'pty-exit', exitCode),
      recordCompactLink,
      followCompactLinks,
      cleanupSessionDir,
    },
  })
}

/** Engine of the transcript a resume continues; null when there is none. A
 *  transcript of an engine this server does not run is refused: continuing it
 *  on Claude would hand the chat to the wrong engine. */
function resumedEngine(settingsDir: string, conversationId: string): AgentEngineId | null {
  let engine: ReturnType<typeof transcriptEngine>
  try {
    engine = transcriptEngine(nativeTranscriptPath({ settingsDir, nativeId: conversationId })!)
  } catch {
    return null
  }
  if (engine !== null && typeof engine === 'object') throw new UnknownEngineError(engine.unknown)
  return engine
}

// How long a session survives after its client WS drops without an explicit
// session:end. Killing the CLI the instant the socket closed is what used to
// corrupt conversation JSONL (mid-write kill + instant-reconnect double
// writer) — see task #44.
export function detachGraceMs(): number {
  return Number(process.env.OCB_DETACH_GRACE_MS || 10 * 60 * 1000)
}
const DETACH_GRACE_MS = detachGraceMs()
// After a polite kill signal, how long we give the CLI to flush + exit
// before escalating to SIGKILL.
const KILL_ESCALATE_MS = 3000
/** How long an exiting session stays resolvable for its own SessionEnd relay.
 *  Deliberately short: it only has to outlive the CLI's own exit dispatch, and
 *  SIGKILL escalation plus the PTY exit event normally close it sooner. */
const TEARDOWN_GRACE_MS = 5000

/**
 * Wait for the session's PTY to exit, escalating to SIGKILL after
 * KILL_ESCALATE_MS (or sending SIGKILL immediately when `immediate: true`,
 * used for an already-idle switched-away engine whose transcript has already
 * been flushed). Resolves once the process is gone (or after the post-SIGKILL
 * grace) — callers use this to guarantee the old CLI stopped writing before
 * the new engine takes over.
 */
/** The signal that ends a session's process for certain, or none: node-pty on
 * Windows has no signals — kill() always terminates, and a named signal throws
 * later, outside any try, as an uncaught exception. A virtual PTY (an engine
 * without a CLI process) takes the signal itself. */
export function hardKillSignal(session: PtySession): 'SIGKILL' | undefined {
  return process.platform === 'win32' && !(session.pty instanceof VirtualPty) ? undefined : 'SIGKILL'
}

function killPtyAndWait(session: PtySession, options?: { immediate?: boolean }): Promise<void> {
  const immediate = Boolean(options?.immediate)
  const hard = hardKillSignal(session)
  const hardStopMs = immediate ? 1000 : KILL_ESCALATE_MS + 1000
  return new Promise<void>((resolve) => {
    let settled = false
    const finish = () => {
      if (!settled) {
        settled = true
        if (escalate) clearTimeout(escalate)
        clearTimeout(hardStop)
        resolve()
      }
    }
    const sub = session.pty.onExit(() => {
      sub.dispose()
      finish()
    })
    // On a Windows PTY the first kill() already terminates; a second one while
    // node-pty's console-list helper still runs crashes the process.
    const escalate =
      immediate || !hard
        ? null
        : setTimeout(() => {
            try {
              session.pty.kill(hard)
            } catch {
              /* already gone */
            }
          }, KILL_ESCALATE_MS)
    // SIGKILL cannot be ignored — if onExit still hasn't fired shortly after,
    // the process is gone and node-pty just lost the event; don't hang forever.
    const hardStop = setTimeout(finish, hardStopMs)
    try {
      session.pty.kill(immediate ? hard : undefined)
    } catch {
      finish()
    }
  })
}

/**
 * Client WS dropped without an explicit session:end — keep the CLI alive for
 * a grace window awaiting reattach (network blip, app restart). The reaper
 * still covers long-abandoned sessions.
 */
export function detachSession(sessionId: string): void {
  const session = sessions.get(sessionId)
  if (!session) return
  if (session.state !== 'running') {
    destroySession(sessionId, 'detach_not_running')
    return
  }
  if (session.detachGraceTimer) return // already detached

  lifecycleLog('session_detach', { sessionId, graceMs: DETACH_GRACE_MS })
  session.outputDebounce?.reset()
  session.detachedAt = new Date()
  notifySessionAttachmentChanged(session)
  session.detachGraceTimer = setTimeout(() => {
    debugLog('Detach grace expired — destroying session', { sessionId })
    destroySession(sessionId, 'detach_grace')
  }, DETACH_GRACE_MS)
  debugLog('Session detached (client WS closed), awaiting reattach', {
    sessionId,
    graceMs: DETACH_GRACE_MS,
  })
}

/**
 * Bind a fresh client WS to a live session (reattach after a network blip).
 * All send paths read session.ws dynamically, so swapping it is enough for
 * output/jsonl/streaming to follow. Pending elicitation widgets are re-sent,
 * and the CLI gets a resize nudge so its TUI repaints for the new client.
 */
export function reattachSession(session: PtySession, ws: WS): void {
  lifecycleLog('session_reattach', { sessionId: session.id })
  if (session.detachGraceTimer) {
    clearTimeout(session.detachGraceTimer)
    session.detachGraceTimer = null
  }
  session.outputDebounce?.reset()
  session.detachedAt = null
  session.ws = ws
  sessionCliControl(session)?.replay()
  session.agentInput?.replay?.()
  replaySubmissionReceipts(session)
  session.lastActivityAt = new Date()
  notifySessionAttachmentChanged(session)
  resendSessionUsage(session)
  resendSessionTitle(session)

  for (const [requestId, pe] of session.pendingElicitations) {
    sendToClient(ws, {
      type: 'elicitation:request',
      requestId,
      toolName: pe.toolName,
      message: pe.message,
      requestedSchema: pe.requestedSchema,
    })
  }
  resendUndeliveredMcpCalls(session)

  // Instant console restore: replay the buffered raw PTY output so the new
  // client's xterm reconstructs the CURRENT screen immediately (it parses the
  // escape sequences — alt-screen clears/repaints land on the right final
  // state). Without this the console stayed blank until the resize-nudge below
  // made the CLI repaint — most visible after the bridge-shim hard-reload on WS
  // reconnect, which mounts a fresh empty xterm. The nudge still fires as an
  // authoritative refresh a moment later.
  if (session.outputBuffer.length > 0) {
    sendToClient(ws, { type: 'session:output', data: session.outputBuffer.join('\n') })
  }

  try {
    const { cols, rows } = session.pty
    if (cols > 2) {
      session.pty.resize(cols - 1, rows)
      setTimeout(() => {
        try {
          session.pty.resize(cols, rows)
        } catch {
          /* exited */
        }
      }, 150)
    }
  } catch {
    /* exited */
  }

  debugLog('Session reattached to new client WS', { sessionId: session.id })
}

/**
 * Find a live session for this token that already runs the given
 * conversation — the reattach target for session:resume.
 */
export function findSessionByConversation(tokenId: string, conversationId: string): PtySession | undefined {
  for (const s of sessions.values()) {
    if (s.tokenId !== tokenId || s.state !== 'running') continue
    // Матч и по ПРЕЖНИМ id (авто-compact сменил файл, клиент мог перезапуститься
    // со старым id из metadata — живую сессию нельзя терять: холодный резюм
    // старого id воскрешал скомпакченный файл, «откат чата»).
    if (s.cliConversationId === conversationId || s.conversationAliases?.includes(conversationId)) return s
  }
  return undefined
}

// ── Персист цепочки компактов: old conversationId → new ─────────────────
// Живёт дольше PTY: после смерти сессии холодный резюм по старому id обязан
// дойти до新ейшего файла цепочки.
const COMPACT_LINKS_PATH = path.join(os.homedir(), '.claude', 'open-claude-bridge', 'compact-links.json')
const COMPACT_LINKS_CAP = 500

export function recordCompactLink(oldId: string, newId: string): void {
  try {
    let links: Record<string, string> = {}
    try {
      links = JSON.parse(fs.readFileSync(COMPACT_LINKS_PATH, 'utf-8')) as Record<string, string>
    } catch {
      /* first write */
    }
    links[oldId] = newId
    const keys = Object.keys(links)
    if (keys.length > COMPACT_LINKS_CAP) {
      for (const k of keys.slice(0, keys.length - COMPACT_LINKS_CAP)) delete links[k]
    }
    fs.mkdirSync(path.dirname(COMPACT_LINKS_PATH), { recursive: true })
    // tmp+rename: рестарт приложения резюмит пачку вкладок разом, параллельные
    // read→modify→write затирали рёбра друг друга (потерянное ребро = резюм
    // устаревшего id = дыра в чате). rename атомарен в пределах каталога.
    const tmp = `${COMPACT_LINKS_PATH}.tmp-${process.pid}-${Date.now()}`
    fs.writeFileSync(tmp, JSON.stringify(links))
    fs.renameSync(tmp, COMPACT_LINKS_PATH)
  } catch (err) {
    warnLog('recordCompactLink failed', { err: String(err) })
  }
}

/** Пройти цепочку компактов до свежайшего id (≤10 прыжков, гард циклов). */
export function followCompactLinks(conversationId: string): string {
  try {
    const links = JSON.parse(fs.readFileSync(COMPACT_LINKS_PATH, 'utf-8')) as Record<string, string>
    let current = conversationId
    const seen = new Set<string>([current])
    for (let hop = 0; hop < 10; hop++) {
      const next = links[current]
      if (!next || seen.has(next)) break
      seen.add(next)
      current = next
    }
    return current
  } catch {
    return conversationId
  }
}

/**
 * Destroy a session: kill PTY, clean up temp files.
 */
export function destroySession(sessionId: string, reason: DestroyReason = 'unspecified'): void {
  const session = sessions.get(sessionId)
  if (!session) return
  if (session.teardown) return

  lifecycleLog('session_destroy', {
    sessionId,
    reason,
    ageMs: Date.now() - session.createdAt.getTime(),
    idleMs: Date.now() - session.lastActivityAt.getTime(),
  })
  debugLog('Destroying session', { sessionId })
  if (session.detachGraceTimer) {
    clearTimeout(session.detachGraceTimer)
    session.detachGraceTimer = null
  }
  // The CLI fires SessionEnd on its way out, so the hook registry and the
  // session lookup have to survive the kill: clearing them here is what made
  // that relay call answer `Unknown session`. Keep the instance until its
  // delivery settles — normal MCP and hook traffic is already refused (see
  // isSessionTearingDown), only the exiting session's own SessionEnd still
  // resolves, and every path funnels into the single idempotent finalizer.
  session.state = 'exiting'
  session.outputDebounce?.dispose()
  session.teardown = { startedAt: Date.now(), timer: null, finalized: false }
  sessionClosing(session, reason)
  if (!isProcessContinuityStop(session) && !session.isRestarting)
    sendToClient(session.ws, { type: 'session:closing', sessionId })
  session.jsonlWatcher?.stop()
  // The exiting CLI must not keep a server→client MCP stream (or a pending
  // tools/list_changed) alive past its session.
  closeToolNotificationStream(sessionId)
  session.statusLineWatcher?.stop()

  // Polite kill first; escalate to SIGKILL if the CLI hasn't exited in time
  // (it flushes its JSONL on the way out — a hard kill here is what used to
  // tear transcripts).
  try {
    session.pty.kill()
  } catch {}
  // Where the first kill() already terminates (a Windows PTY) there is no
  // escalation: a second kill there crashes the process.
  const hard = hardKillSignal(session)
  if (hard) {
    setTimeout(() => {
      if (session.state !== 'exited') {
        try {
          session.pty.kill(hard)
        } catch {
          /* already gone */
        }
      }
    }, KILL_ESCALATE_MS)
  }
  // Watcher уже остановлен, а CLI на выходе мог финализировать НОВЫЙ файл
  // цепочки — без этого скана ребро терялось навсегда и следующий резюм шёл
  // по устаревшему id (дыра в чате). Отложенный скан ловит файл после смерти.
  const chainBase = session.cliConversationId
  const chainDir = session.settingsDir
  if (chainBase && chainDir) {
    setTimeout(() => {
      void resolveNewestInChain(chainDir, chainBase)
        .then((tip) => {
          if (tip && tip !== chainBase) {
            infoLog('Post-kill chain scan: recording missed edge', { from: chainBase, tip })
            recordCompactLink(chainBase, tip)
          }
        })
        .catch(() => {
          /* best-effort */
        })
    }, KILL_ESCALATE_MS + 2000)
  }
  // Bound stopping the CLI, not delivery of SessionEnd. Once stopped, the
  // finalizer waits for the executor's actual receipt/deadline.
  session.teardown.timer = setTimeout(() => finalizeTeardownFor(session, 'timeout', -1), TEARDOWN_GRACE_MS)
}

/**
 * Stop an idle session's CLI on purpose. The teardown is the ordinary one
 * (transcript archived, MCP endpoint and hooks released), but the client is
 * neither told the session exited nor detached: the WS layer keeps the chat
 * and respawns it with `--resume` on the next message. Resolves once the
 * session is finalized, so a wake never runs two writers on one transcript.
 */
export function hibernateSession(sessionId: string): Promise<void> {
  const session = sessions.get(sessionId)
  if (!session) return Promise.resolve()
  if (session.teardown) return sessionClosing(session).done.then(() => {})
  session.hibernating = true
  const done = sessionClosing(session).done.then(() => {})
  destroySession(sessionId, 'hibernate')
  return done
}

/** True between `destroySession()` and the finalizer. Callers use it to refuse
 *  work an exiting session must no longer accept. */
export function isSessionTearingDown(sessionId: string): boolean {
  return Boolean(sessions.get(sessionId)?.teardown)
}

/** Close the teardown window. Idempotent, and bound to the session instance:
 *  a session id that got reused after cleanup can never be torn down by a
 *  finalizer scheduled for its predecessor. */
export function finalizeSessionTeardown(
  sessionId: string,
  reason: 'session-end' | 'pty-exit' | 'timeout',
  exitCode: number,
): void {
  const session = sessions.get(sessionId)
  if (!session) return
  // Only a real PTY exit may end a session nobody is tearing down. The CLI also
  // fires SessionEnd while it keeps running (`/clear`, in-session `/resume`);
  // finalizing on that rejected the live CLI's in-flight tools with
  // `Session destroyed` and unregistered its MCP endpoint (INC-2026-0093).
  if (reason === 'session-end' || (reason !== 'pty-exit' && !session.teardown)) return
  finalizeTeardownFor(session, reason, exitCode)
}

/** Instance-bound half of the finalizer. Everything scheduled ahead of time
 *  goes through here: a timer armed for one session must never tear down a
 *  later session that happens to carry the same id. */
const finalizingHooks = new WeakSet<PtySession>()
function finalizeTeardownFor(
  session: PtySession,
  reason: 'session-end' | 'pty-exit' | 'timeout',
  exitCode: number,
): void {
  const sessionId = session.id
  if (sessions.get(sessionId) !== session) return
  if (finalizingHooks.has(session)) return
  finalizingHooks.add(session)
  sessionClosing(session)
  const teardown = session.teardown
  if (teardown) {
    if (teardown.finalized) return
    teardown.finalized = true
    if (teardown.timer) {
      clearTimeout(teardown.timer)
      teardown.timer = null
    }
    debugLog('Session teardown finalized', { sessionId, reason, waitedMs: Date.now() - teardown.startedAt })
  }
  lifecycleLog('session_finalize', {
    sessionId,
    reason,
    exitCode,
    waitedMs: teardown ? Date.now() - teardown.startedAt : 0,
  })
  // Снимок расшифровки на выходе: беседу, которую больше не открывали, путь
  // резюма не скопировал бы никогда, и уборка CLI унесла бы её вместе с
  // возможностью резюма (INC-2026-0054).
  if (session.conversation) {
    void archiveConversation(session.conversation).catch(() => {})
  } else if (session.cliConversationId) {
    void archiveTranscriptForSession(session.settingsDir, session.cliConversationId)
  }
  const complete = () => {
    // Recording the outcome may fail (a full disk): the release below must not.
    let outcome: ReturnType<typeof completeSessionEnd> = 'error'
    try {
      flushHookNotices(session)
      outcome = completeSessionEnd(session)
    } catch (error) {
      console.warn('Could not record the SessionEnd outcome', sessionId, error)
    }
    if (!isProcessContinuityStop(session) && !session.isRestarting) {
      sendToClient(session.ws, { type: 'session:closed', sessionId, outcome })
      sendToClient(session.ws, { type: 'session:exit', sessionId, code: exitCode })
    }
    if (sessions.get(sessionId) !== session) return
    cancelSessionLocalExecs(sessionId)
    clearHookSession(sessionId)
    clearHookNotices(sessionId)
    forgetUserStatusLine(sessionId)
    cleanupSession(sessionId)
    eventBus.emit('session:destroyed', {
      sessionId,
      tokenId: session.tokenId,
      userName: session.userName,
      exitCode,
    })
  }
  const delivery = startBridgeSessionEnd(session, reason)
  if (delivery) void delivery.then(complete)
  else complete()
}

/** The model and effort a restart launches with (an engine driver's
 *  `changeSettings` outcome); null: the engine's own default. */
export interface RestartSettings {
  model: string | null
  effort: string | null
  reason?: 'model' | 'effort'
}

const retiredSubmissions = new WeakMap<PtySession, { moved: CarriedSubmission[]; returned: CarriedSubmission[] }>()

/** Submissions retired from a session right before settings-restart teardown. */
export function takeRetiredSubmissions(session: PtySession): {
  moved: CarriedSubmission[]
  returned: CarriedSubmission[]
} {
  const carried = retiredSubmissions.get(session)
  retiredSubmissions.delete(session)
  return carried ?? { moved: [], returned: [] }
}

/**
 * Restart a session with new launch settings. A chat whose native
 * conversation exists resumes it (restartResumed); an empty chat — no
 * conversation yet, or one its engine never wrote — starts afresh on the same
 * engine with the new settings.
 */
export async function restartWithSettings(
  sessionId: string,
  settings: RestartSettings,
  ws: WS,
  userName: string,
  tokenId: string,
): Promise<PtySession> {
  const session = sessions.get(sessionId)
  if (!session) throw new Error('Session not found')
  const driver = engineDriver(engineOrLegacy(session.engine))
  const id = session.cliConversationId
  if (id && (session.conversation || driver.hasNativeConversation?.(session.settingsDir, id) !== false))
    return restartResumed(sessionId, settings, ws, userName, tokenId)
  // The client registered its tools and sent the chat's context once, at
  // create: the fresh start keeps them (a copy, the old session is torn down).
  const carried = {
    registeredTools: [...session.registeredTools],
    registeredResources: [...session.registeredResources],
    registeredResourceTemplates: [...session.registeredResourceTemplates],
    registeredPrompts: [...session.registeredPrompts],
  }
  retiredSubmissions.set(session, sessionCliControl(session)?.retire() ?? { moved: [], returned: [] })
  session.isRestarting = true
  destroySession(sessionId, settings.model !== session.model ? 'model_restart' : 'effort_restart')
  await sessionClosing(session).done
  const start = (chosen: RestartSettings) =>
    createSession(ws, userName, tokenId, {
      ...engineSwitchLaunchContext(session.launchConfig),
      ...(session.launchConfig?.permissionMode ? { permissionMode: session.launchConfig.permissionMode } : {}),
      ...(session.launchConfig?.claudePermissionMode
        ? { claudePermissionMode: session.launchConfig.claudePermissionMode }
        : {}),
      engine: session.engine,
      cwd: session.cwd,
      cols: 120,
      rows: 40,
      model: chosen.model || undefined,
      effort: chosen.effort || undefined,
      protocolVersion: session.streamProtocol ?? 0,
      host: session.host,
      bearerHash: session.bearerHash,
      carryRegistrations: carried,
    })
  return startOrRestore(start, settings, { model: session.model ?? null, effort: session.effort ?? null })
}

async function startOrRestore(
  start: (settings: RestartSettings) => Promise<PtySession>,
  settings: RestartSettings,
  previous: RestartSettings,
  undo: () => void = () => {},
): Promise<PtySession> {
  try {
    return await start(settings)
  } catch (error) {
    undo()
    // The old CLI is already gone (one writer per transcript): the chat must
    // not stay without one. The last working settings are retried, spaced out,
    // before the failure is reported with no live session.
    let restored: PtySession | null = null
    for (let attempt = 0; attempt < RESTORE_ATTEMPTS && !restored; attempt++) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, RESTORE_RETRY_MS * attempt))
      restored = await start(previous).catch((restoreError: unknown) => {
        warnLog('Restart: restoring the previous settings failed', {
          attempt: attempt + 1,
          error: restoreError instanceof Error ? restoreError.message : String(restoreError),
        })
        return null
      })
    }
    throw new RestartFailedError(error instanceof Error ? error.message : String(error), restored)
  }
}
const RESTORE_ATTEMPTS = 3
const RESTORE_RETRY_MS = 250

/** Restart a session with a new effort level, resuming its conversation. */
export async function restartWithEffort(
  sessionId: string,
  effort: string,
  ws: WS,
  userName: string,
  tokenId: string,
): Promise<PtySession> {
  const model = sessions.get(sessionId)?.model ?? null
  return restartResumed(sessionId, { model, effort, reason: 'effort' }, ws, userName, tokenId)
}

/** Restart a session with a new model, resuming its conversation. */
export async function restartWithModel(
  sessionId: string,
  model: string,
  ws: WS,
  userName: string,
  tokenId: string,
): Promise<PtySession> {
  const effort = sessions.get(sessionId)?.effort ?? null
  return restartResumed(sessionId, { model, effort, reason: 'model' }, ws, userName, tokenId)
}

/**
 * Kills the current PTY (suppressing exit events) and creates a new session
 * that resumes the same conversation with the new model and effort flags.
 */
async function restartResumed(
  sessionId: string,
  settings: RestartSettings,
  ws: WS,
  userName: string,
  tokenId: string,
): Promise<PtySession> {
  const session = sessions.get(sessionId)
  if (!session) throw new Error('Session not found')
  if (!session.cliConversationId) throw new Error('No conversationId — cannot resume')
  if (engineDriver(engineOrLegacy(session.engine)).resume === 'unsupported')
    throw new EngineResumeUnsupportedError(engineOrLegacy(session.engine))

  const conversationId = session.cliConversationId
  const cwd = session.cwd
  const oldSettingsDir = session.settingsDir
  const { model, effort } = settings
  const modelChanged = !!model && model !== session.model

  debugLog('Restarting session with new settings', { sessionId, model, effort, conversationId })
  // Later respawns would otherwise fall back to the older transcript level or
  // model (a wake, a server restart).
  if (effort && effort !== session.effort) rememberEffortSelection(conversationId, effort)
  if (modelChanged && model) rememberModelSelection(conversationId, model)

  // Mark as restarting so onExit handler doesn't send session:exit
  retiredSubmissions.set(session, sessionCliControl(session)?.retire() ?? { moved: [], returned: [] })
  session.isRestarting = true
  // The respawned CLI's system prompt names the current effort and instructions.
  forgetEffortChange(session)
  forgetInstructionsUpdate(session)
  // Keep queued /model notices across effort-only restarts (the model did not
  // change again, so recordRestartModelSwitch will not recreate them).
  if (modelChanged && settings.reason !== 'effort') forgetLiveModelSwitch(session)
  session.outputDebounce?.dispose()
  closeTerminalQueue(session)
  sessionCliControl(session)?.close()

  // Stop JSONL watcher before killing PTY
  session.jsonlWatcher?.stop()
  session.statusLineWatcher?.stop()

  // Tear down streaming proxy before respawn — new session will start its own.
  if (session.streamingProxy) {
    void session.streamingProxy.stop().catch(() => {})
    session.streamingProxy = undefined
  }

  // Kill current PTY and WAIT for it to exit — spawning the new --resume CLI
  // while the old one is still flushing used to interleave two writers on
  // the same conversation JSONL (chain forks / torn lines).
  sessionClosing(session, 'restart')
  await killPtyAndWait(session)
  finishRetiredSessionHooks(session, 'restart')
  // The CLI flushed its transcript on the way out: copy the rest (conversations).
  session.segmentPump?.stop()

  // Reject the OLD session's in-flight MCP calls before we drop it — the restart
  // path skips cleanupSession() (isRestarting suppresses onExit), so without this
  // an interactive tool call pending at model/effort-change time would leak in the
  // shared pendingMcpCalls map forever.
  rejectPendingForSession(sessionId, 'Session restarting')
  // The respawned CLI gets a new session id and its own MCP stream; the old
  // id's stream and pending tools/list_changed flag go with it.
  closeToolNotificationStream(sessionId)
  // Remove from sessions map (without broadcasting exit events)
  sessions.delete(sessionId)
  // The segment runs the new model from now on (resume and later switches).
  const manifest = modelChanged && session.conversation ? loadManifest(session.conversation.dir) : null
  if (manifest && model) {
    activeSegment(manifest).model = model
    saveManifest(manifest)
  }
  const previous = {
    model: session.model ?? session.launchConfig?.model ?? null,
    effort: session.effort ?? session.launchConfig?.effort ?? null,
  }
  const undoSwitch =
    modelChanged && model && settings.reason !== 'effort'
      ? await recordRestartModelSwitch(session, previous.model, model)
      : () => {}

  // Create new session with resume + settings, reusing settingsDir so CLI finds JSONL
  const start = (chosen: RestartSettings) =>
    createSession(ws, userName, tokenId, {
      ...session.launchConfig,
      engine: session.engine,
      cwd,
      cols: 120,
      rows: 40,
      resumeConversationId: conversationId,
      model: chosen.model || undefined,
      effort: chosen.effort || undefined,
      reuseSettingsDir: oldSettingsDir,
      // A conversation's segment restarts as itself (resolved from the manifest).
      ...(session.conversation ? { conversation: session.conversation } : {}),
      bearerHash: session.bearerHash,
      host: session.host,
      // The client registered its MCP tools once, at create; a respawn keeps them.
      carryRegistrations: session,
    })
  // The choice was recorded for later respawns; a failed start takes it back.
  const undo = () => {
    undoSwitch()
    if (effort && effort !== previous.effort && previous.effort)
      rememberEffortSelection(conversationId, previous.effort)
    if (modelChanged && previous.model) rememberModelSelection(conversationId, previous.model)
    if (manifest && previous.model) {
      activeSegment(manifest).model = previous.model
      saveManifest(manifest)
    }
  }
  return startOrRestore(start, settings, previous, undo)
}

export interface EngineSwitchResult {
  session: PtySession
  /** Milliseconds: preparing the conversation (files only, no model call),
   *  starting the joining engine, and stopping the leaving one (in parallel
   *  with the next turn, after the switch is reported). */
  timings: { prepareMs: number; startMs: number; retireMs: number; tailMs: number; totalMs: number }
  /** History the joining engine gets with its first turn (UTF-8 bytes). */
  contextBytes: number
  engineNotice?: string
  /** The leaving CLI's queue: `moved` goes to the joining engine, `returned`
   *  back to the user (CliSubmissions.retire). */
  carried: { moved: CarriedSubmission[]; returned: CarriedSubmission[] }
}

/** Stop a session the engine switch replaced. Its transcript is copied up to
 *  the end first; what the dying CLI still writes reaches the unified log
 *  through the pump's last copy (the log skips entries it already has). */
async function retireSwitchedSession(old: PtySession, options?: { immediate?: boolean }): Promise<void> {
  const t0 = performance.now()
  retiring.add(old)
  try {
    sessionClosing(old, 'engine_switch')
    await killPtyAndWait(old, options)
    finishRetiredSessionHooks(old, 'engine_switch')
  } catch (error) {
    settleSwitchNotices(old)
    throw error
  } finally {
    old.segmentPump?.stop()
    if (old.conversation) void archiveConversation(old.conversation).catch(() => {})
    else if (old.cliConversationId) void archiveTranscriptForSession(old.settingsDir, old.cliConversationId)
    debugLog('Switched-away engine stopped', { sessionId: old.id, ms: Math.round(performance.now() - t0) })
  }
}

/** The retiring instance owns its receipt. Starting its replacement must not
 * wait for user code; keep the old relay registration alive until settlement. */
function finishRetiredSessionHooks(session: PtySession, reason: string): void {
  const finish = (): void => {
    completeSessionEnd(session)
    forgetSessionHooks(session)
    // One summary for the switch: the joining engine's set and the leaving
    // engine's SessionEnd outcome, after the switch marker.
    settleSwitchNotices(session)
    // A replacement registered under the same ID owns that registry now.
    const current = sessions.get(session.id)
    if (current && current !== session) return
    cancelSessionLocalExecs(session.id)
    clearHookSession(session.id)
    clearHookNotices(session.id)
  }
  const delivery = startBridgeSessionEnd(session, reason)
  if (delivery) void delivery.then(finish, finish)
  else finish()
}

/** The chat's effort as the joining engine takes it (its driver's scale);
 *  undefined: the engine starts on its own default. */
export function switchedEffort(effort: string | null | undefined, engine: AgentEngineId): string | undefined {
  return effort ? engineDriver(engine).switchEffort(effort) : undefined
}

/** What an engine switch keeps from the chat's launch: the client-supplied
 *  context of the chat. Not the engine's own choices (model, effort), the
 *  resume/segment placement the switch plans itself, the terminal size, nor a
 *  new chat's one-shot history cursor. */
export function engineSwitchLaunchContext(launch: SessionConfig | undefined): SessionConfig {
  if (!launch) return {}
  const keep: SessionConfig = {}
  if (launch.hookSyncFailed) keep.hookSyncFailed = true
  if (launch.codexHookProtocol) keep.codexHookProtocol = launch.codexHookProtocol
  if (launch.basePrompt !== undefined) keep.basePrompt = launch.basePrompt
  if (launch.thinkingDisplay !== undefined) keep.thinkingDisplay = launch.thinkingDisplay
  if (launch.transcriptMirrorDir !== undefined) keep.transcriptMirrorDir = launch.transcriptMirrorDir
  if (launch.extraArgs !== undefined) keep.extraArgs = launch.extraArgs
  if (launch.isSubAgent !== undefined) keep.isSubAgent = launch.isSubAgent
  if (launch.parentSessionId !== undefined) keep.parentSessionId = launch.parentSessionId
  return keep
}

/**
 * Continue the chat's conversation on the other engine, in the same chat
 * (conversation/manifest.ts). The joining engine starts first, beside the
 * leaving one; only once it runs does the conversation move to it (marker,
 * manifest, client reset) and the leaving engine stop. A start that fails
 * changes nothing: the leaving engine keeps the chat. An empty chat simply
 * restarts on the other engine.
 */
export async function switchSessionEngine(
  sessionId: string,
  target: { engine: AgentEngineId; model: string | null },
  ws: WS,
  userName: string,
  tokenId: string,
  shownTurn?: unknown,
): Promise<EngineSwitchResult> {
  const old = sessions.get(sessionId)
  if (!old) throw new Error('Session not found')
  const t0 = performance.now()
  const fromEngine = old.engine
  if (!fromEngine) throw new Error('Session has no engine')
  if (engineDriver(fromEngine).navigationBusy?.(old))
    throw new Error('History navigation must be reconciled before switching engines')
  const known = old.conversation ? loadManifest(old.conversation.dir) : null
  debugLog('Switching engine', { sessionId, from: fromEngine, to: target.engine, model: target.model })

  const folderSuffix = old.cwd ? '-' + sanitizeDirName(old.cwd) : ''
  const sessionsDir = path.join(SESSIONS_BASE, tokenId + folderSuffix)
  // Until the switch commits, the session it starts is not the running
  // segment: the background sync stays off this conversation meanwhile.
  const releaseSync = known ? holdConversationSync({ id: known.id, dir: known.dir }) : () => {}
  let stagedDir: string | undefined
  // The leaving instance's declarations, before the joining engine registers
  // under the same ID; the switch's hook summary waits for its SessionEnd.
  rememberSessionHooks(old)
  holdHookSummary(sessionId)
  try {
    old.segmentPump?.flush()
    const nativeId = known ? activeSegment(known).nativeId : old.cliConversationId
    const native = nativeTranscriptPath({ settingsDir: old.settingsDir, nativeId })
    const settle = async (interrupt: boolean) => {
      const stopped = await settleSwitchTurn(old, engineDriver(fromEngine), native, shownTurn, interrupt)
      if (stopped.timedOut) warnLog('Engine switch: native turn end timed out', { sessionId, engine: fromEngine })
      // Flush only after the native writer has had its interruption grace period.
      old.segmentPump?.flush()
      let transcript: { file: string; nativeEnd: number } | undefined
      if (!interrupt && stopped.entries.length && known) {
        UnifiedLog.of(unifiedLogPath(known)).append(stopped.entries)
      } else if (!interrupt && stopped.entries.length && native) {
        // The leaving CLI remains the sole writer of its native file. Stage
        // missing text separately until the first switch commits.
        stagedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-switch-'))
        const file = path.join(stagedDir, 'interrupted.jsonl')
        if (fs.existsSync(native)) fs.copyFileSync(native, file)
        else fs.writeFileSync(file, '')
        const nativeEnd = fs.statSync(file).size
        new UnifiedLog(file).append(stopped.entries)
        transcript = { file, nativeEnd }
      }
      return transcript
    }
    return await switchEngineHeld({
      old,
      sessionId,
      known,
      fromEngine,
      sessionsDir,
      target,
      ws,
      userName,
      tokenId,
      t0,
      settle,
    })
  } finally {
    if (stagedDir) fs.rmSync(stagedDir, { recursive: true, force: true })
    releaseSync()
    if (!retiring.has(old)) {
      // Abandoned before the leaving engine stopped: it keeps the chat, and
      // the failed target's declarations are not reported.
      keepSessionHooks(old)
      abandonHookSummary(old.id)
    }
  }
}

/** Instances an engine switch is stopping; they release the held summary. */
const retiring = new WeakSet<PtySession>()

function settleSwitchNotices(old: PtySession): void {
  releaseHookSummary(old.id)
  const current = sessions.get(old.id) ?? old
  try {
    flushHookNotices(current)
  } catch (error) {
    warnLog('Engine switch: hook summary could not be delivered', { sessionId: old.id, error: String(error) })
  }
}

interface EngineSwitchStep {
  settle(interrupt: boolean): Promise<{ file: string; nativeEnd: number } | undefined>
  old: PtySession
  sessionId: string
  known: ConversationManifest | null
  fromEngine: AgentEngineId
  sessionsDir: string
  target: { engine: AgentEngineId; model: string | null }
  ws: WS
  userName: string
  tokenId: string
  t0: number
}

async function switchEngineHeld(step: EngineSwitchStep): Promise<EngineSwitchResult> {
  const { old, sessionId, known, fromEngine, sessionsDir, target, ws, userName, tokenId, t0 } = step
  const driver = withWorkspaceAttachments(engineDriver(target.engine), old)
  const plan = await planSwitch({
    manifest: known,
    sessionsDir,
    from: {
      engine: fromEngine,
      nativeId: known ? activeSegment(known).nativeId : old.cliConversationId,
      settingsDir: old.settingsDir,
      model: old.model ?? null,
      cwd: old.cwd,
    },
    target,
    driver,
    // The joining engine's own earlier session may still be stopping (a
    // quick switch back): one writer at a time.
    storeFree: nativeStoreFree,
  })
  const t1 = performance.now()

  const effort = switchedEffort(old.effort, target.engine)
  const continuation = driver.continuation
  // A native session made for this switch goes with it when the switch fails.
  const unused = async (err: unknown) => {
    if (plan) await discardSeeded(plan, continuation)
    throw err
  }
  const requireDelivery = () => {
    if (
      plan?.continuation.reason === 'native_sync_failed' ||
      plan?.continuation.reason === 'native_seed_failed' ||
      plan?.continuation.reason === 'no_native_sync'
    )
      throw new Error('The target engine could not accept the conversation. The current engine is still running.')
  }
  try {
    requireDelivery()
  } catch (err) {
    return unused(err)
  }
  const openTarget = () =>
    createSession(ws, userName, tokenId, {
      // The chat's launch context (the user's standing instructions, thinking
      // display, transcript mirror, sub-agent placement) belongs to the chat, not
      // to the engine: the joining engine starts with it, like a wake or restart.
      ...engineSwitchLaunchContext(old.launchConfig),
      carryRegistrations: old,
      replaces: old,
      cwd: old.cwd,
      cols: 120,
      rows: 40,
      engine: target.engine,
      ...(target.model ? { model: target.model } : {}),
      // The chat keeps the effort the user sees: the joining engine runs on it.
      ...(effort ? { effort } : {}),
      ...(plan
        ? {
            conversation: plan.ref,
            segmentStart: {
              settingsDir: plan.segment.settingsDir,
              ...(plan.segment.nativeId ? { resume: plan.segment.nativeId } : {}),
            },
            deferTranscript: true,
          }
        : {}),
      bearerHash: old.bearerHash,
      protocolVersion: old.streamProtocol ?? 0,
      host: old.host,
    }).catch(unused)
  let session = await openTarget()
  const t2 = performance.now()
  let publication: ReturnType<typeof holdSessionPublication> | undefined
  let committed: ReturnType<typeof commitSwitch> | null = null
  let engineNotice: string | undefined
  let sourceStopped = false
  let targetClosed = false
  const closeTarget = async () => {
    session.isRestarting = true
    sessionClosing(session, 'restart')
    session.outputDebounce?.dispose()
    session.jsonlWatcher?.stop()
    session.statusLineWatcher?.stop()
    if (session.streamingProxy) await session.streamingProxy.stop()
    await killPtyAndWait(session)
    session.segmentPump?.stop()
    rejectPendingForSession(session.id, 'Preparing native continuation')
    closeToolNotificationStream(session.id)
    sessions.delete(session.id)
    targetClosed = true
  }
  const reopenTarget = async () => {
    const prepared = session
    const nativeId = engineDriver(target.engine).openedNativeId?.(prepared)
    if (!nativeId) throw new Error('The target engine did not identify its native session')
    session = await createSession(ws, userName, tokenId, {
      ...prepared.launchConfig,
      carryRegistrations: prepared,
      segmentStart: { settingsDir: prepared.settingsDir, resume: nativeId },
      resumeConversationId: nativeId,
      reuseSettingsDir: prepared.settingsDir,
      deferTranscript: true,
    })
    if (session.resumeNotFound || session.resumedOnFreshThread)
      throw new Error('The target engine could not reopen its prepared native session')
    targetClosed = false
  }
  const refreshTarget = async () => {
    if (!plan) return false
    const previous = await refreshSwitchContext(plan, driver)
    if (!previous) return false
    if (!targetClosed) await closeTarget()
    await discardSeeded(previous, continuation)
    session = await openTarget()
    targetClosed = false
    if (continuation?.openWrite === 'restart') await closeTarget()
    await deliverOpened(plan, continuation, engineDriver(target.engine).openedNativeId?.(session) ?? null)
    requireDelivery()
    if (committed) {
      plan.segment.logStart = committed.segments[committed.active]!.logStart
      committed.segments[committed.active] = plan.segment
      publishHistoryBoundary(plan)
      saveManifest(committed)
    }
    return true
  }
  let retireMs = 0
  let tailMs = 0
  try {
    publication = holdSessionPublication(old.id)
    // The engine could not resume its earlier session and started a new one
    // (a codex thread it no longer has): that one gets the whole conversation.
    if (plan?.segment.nativeId && (session.resumeNotFound || session.resumedOnFreshThread)) {
      await discardSeeded(plan, continuation)
      await resumeLostInPlan(plan, 'native_session_lost', continuation)
      session.resumeNotFound = false
      session.resumedOnFreshThread = false
    }
    // File-backed journals have one writer. Close the prepared target before
    // appending, then reopen that same native session after both deliveries.
    const transcript = await step.settle(false)
    if (plan && transcript) plan.from.transcript = transcript
    const restartTarget = !!plan && continuation?.openWrite === 'restart' && switchTailHasTurns(plan)
    if (restartTarget) {
      await closeTarget()
    }
    if (plan) await deliverOpened(plan, continuation, engineDriver(target.engine).openedNativeId?.(session) ?? null)
    requireDelivery()
    if (!restartTarget && (sessions.get(session.id) !== session || session.state !== 'running'))
      throw new Error(
        'The target engine exited before accepting the conversation. The current engine is still running.',
      )
    // Freeze publication, not generation: a failed late delivery must leave
    // the source's running turn intact, including frames produced meanwhile.
    if (plan) {
      if (transcript) plan.from.transcript = transcript
      await refreshTarget()
      await deliverSwitchTail(plan, continuation, engineDriver(target.engine).openedNativeId?.(session) ?? null)
    }
    requireDelivery()
    if (targetClosed) {
      await reopenTarget()
    }
    if (sessions.get(session.id) !== session || session.state !== 'running')
      throw new Error(
        'The target engine exited before accepting the conversation. The current engine is still running.',
      )
    publication.seal()
    // Persist the accepted target before interrupting a working source. A
    // failed manifest replace still rolls back with its answer running.
    committed = plan ? commitSwitch(plan) : null
    if (plan && committed) {
      if (!known) {
        old.conversation = plan.ref
        old.segmentPump = startSegmentPump(plan.ref, undefined, committed.active - 1) ?? undefined
      }
      plan.existing = true
    }
    const wasWorking = Boolean(engineDriver(fromEngine).switchTurn?.working(old))
    await step.settle(true)
    old.segmentPump?.flush()
    old.isRestarting = true
    // Always wait for the leaving CLI to exit and complete its final segment
    // pump flush BEFORE deliverSwitchTail / attachTranscript so late native
    // writes can never land in the new engine's segment. When no turn is in
    // flight (`!wasWorking`), terminate immediately with SIGKILL after flush
    // instead of waiting KILL_ESCALATE_MS (3 s) for a polite exit.
    const retireStart = performance.now()
    await retireSwitchedSession(old, { immediate: !wasWorking })
    retireMs = Math.round(performance.now() - retireStart)
    sourceStopped = true
    if (plan) {
      const tailStart = performance.now()
      await refreshTarget()
      const reopen = continuation?.openWrite === 'restart' && switchTailHasTurns(plan, true)
      if (reopen && !targetClosed) await closeTarget()
      await deliverSwitchTail(
        plan,
        continuation,
        engineDriver(target.engine).openedNativeId?.(session) ?? null,
        true,
        true,
      )
      if (targetClosed) await reopenTarget()
      tailMs = Math.round(performance.now() - tailStart)
    }
    if (plan && !known) engineDriver(fromEngine).conversationAssigned?.(old, plan.ref.id)
    publication.finish(true)
  } catch (err) {
    if (!committed) {
      // Suppress session:closed / session:exit on the shared live WebSocket:
      // the leaving engine still owns this socket and stays running untouched.
      session.isRestarting = true
      destroySession(session.id, 'engine_switch')
      publication?.finish(false)
      return unused(err)
    }
    // The target already accepted the conversation and owns its durable
    // segment. Never replace a failed final append with a hidden user turn.
    engineNotice = `Native continuation is pending; sending is paused: ${String(err)}`
    warnLog('Engine switch: final native delivery pending', { sessionId, error: String(err) })
    if (plan) {
      plan.segment.nativeDelivery ??= {
        from: plan.segment.syncedTo ?? 0,
      }
      try {
        committed.segments[committed.active] = plan.segment
        saveManifest(committed)
      } catch (error) {
        warnLog('Engine switch: pending delivery could not be persisted', { sessionId, error: String(error) })
      }
    }
    if (sessions.get(session.id) !== session) {
      try {
        await reopenTarget()
      } catch (error) {
        session.state = 'exited'
        engineNotice += ` Reopening the native session failed: ${String(error)}`
      }
    }
    publication?.finish(true)
  }
  // The leaving engine stops talking to the client; the client replays the
  // unified log. Its queue goes with it: what it never got moves on, what it
  // got unconfirmed goes back to the user (session-ws reports both).
  const carried = sessionCliControl(old)?.retire() ?? { moved: [], returned: [] }
  old.isRestarting = true
  old.outputDebounce?.dispose()
  old.jsonlWatcher?.stop()
  old.statusLineWatcher?.stop()
  if (old.streamingProxy) {
    void old.streamingProxy.stop().catch(() => {})
    old.streamingProxy = undefined
  }
  rejectPendingForSession(sessionId, 'Engine switch')
  closeToolNotificationStream(sessionId)
  sessions.delete(sessionId)
  forgetSwitchTurn(sessionId)
  lifecycleLog('session_destroy', { sessionId, reason: 'engine_switch', ageMs: Date.now() - old.createdAt.getTime() })
  if (plan && committed) {
    // Clients and dashboards that still hold the chat's first id land here.
    if (!known && plan.from.nativeId) recordCompactLink(plan.from.nativeId, committed.id)
    sendToClient(ws, {
      type: 'jsonl:status',
      ...conversationIdentityStamp(session),
      status: 'watching',
      compacted: true,
    })
  }
  session.attachTranscript?.()
  carrySessionTitle(old, session, publishSessionTitle)
  if (!session.sessionTitle && plan) {
    // Non-blocking fallback (rank 0): never stalls the event loop and yields
    // immediately whenever the engine's own title (e.g. agy summary DB) arrives.
    void deriveSessionTitleAsync(session).then((initial) => {
      if (initial && session.state === 'running' && !session.sessionTitle) {
        publishSessionTitle(session, initial, 'fallback')
      }
    })
  }
  const stopped = sourceStopped ? Promise.resolve() : retireSwitchedSession(old)
  // Its native store is not synced until the process is gone.
  noteRetiring(old.settingsDir, stopped)
  void stopped.catch((err) => warnLog('Switched-away engine did not stop cleanly', { sessionId, error: String(err) }))

  const timings = {
    prepareMs: Math.round(t1 - t0),
    startMs: Math.round(t2 - t1),
    retireMs,
    tailMs,
    totalMs: Math.round(performance.now() - t0),
  }
  const contextBytes = plan?.segment.contextBytes ?? 0
  infoLog('Engine switched', {
    from: fromEngine,
    to: target.engine,
    conversation: plan?.ref.id ?? null,
    contextBytes,
    ...(plan ? { continuation: plan.continuation } : {}),
    ...timings,
  })
  if (plan)
    lifecycleLog('engine_continue', {
      conversationId: plan.ref.id,
      engine: target.engine,
      continuation: plan.continuation.session,
      delivery: plan.continuation.delivery,
      ...(plan.continuation.reason ? { fallback: plan.continuation.reason } : {}),
      bytes: contextBytes,
    })
  return { session, timings, contextBytes, carried, ...(engineNotice ? { engineNotice } : {}) }
}
/**
 * Get a session by ID (for MCP routing).
 */
export function getSession(sessionId: string): PtySession | undefined {
  return sessions.get(sessionId)
}

/**
 * Get all active sessions.
 */
export function getAllSessions(): PtySession[] {
  return [...sessions.values()]
}

/**
 * Count active sessions for a specific user (by tokenId).
 */
export function countUserSessions(tokenId: string): number {
  let count = 0
  for (const s of sessions.values()) {
    if (s.tokenId === tokenId && s.state === 'running') count++
  }
  return count
}

/**
 * Graceful shutdown: stop every CLI and wait for its exit (bounded by the kill
 * escalation), copy its last native lines into the conversation log, archive
 * its transcript. Its settings folder is kept exactly as a normal exit keeps
 * it, so every engine's chat resumes after a restart. The per-session exit
 * path (client notices, hooks) is not run: the server is going away.
 */
export async function shutdownAll(): Promise<void> {
  debugLog('Shutting down all PTY sessions', { count: sessions.size })
  const all = [...sessions]
  sessions.clear()
  await Promise.all(
    all.map(async ([id, session]) => {
      lifecycleLog('session_destroy', { sessionId: id, reason: 'shutdown' })
      session.outputDebounce?.dispose()
      closeTerminalQueue(session)
      sessionCliControl(session)?.close()
      clearSessionInputState(session)
      closeTerminalCommands(session)
      await killPtyAndWait(session)
      try {
        session.jsonlWatcher?.stop()
        session.statusLineWatcher?.stop()
        session.segmentPump?.stop()
      } catch (error) {
        warnLog('Shutdown: last conversation copy failed', { sessionId: id, error: String(error) })
      }
      try {
        if (session.conversation) await archiveConversation(session.conversation)
        else if (session.cliConversationId)
          await archiveTranscriptForSession(session.settingsDir, session.cliConversationId)
      } catch (error) {
        warnLog('Shutdown: transcript archive failed', { sessionId: id, error: String(error) })
      }
      try {
        session.ws.close()
      } catch {}
      closeToolNotificationStream(id)
      if (session.streamingProxy) {
        void session.streamingProxy.stop().catch(() => {
          /* swallow */
        })
        session.streamingProxy = undefined
      }
      // The settings folder stays, as on a normal exit (cleanupSession): it
      // holds what each engine resumes from.
    }),
  )

  rejectAllPending('Server shutting down')
}

// ---------------------------------------------------------------------------
// I/O wrappers — preserve the (sessionId: string) public API by delegating
// to session-io's PtySession-taking helpers.
// ---------------------------------------------------------------------------

/**
 * Write PTY stdin data.
 */
export function writeInput(sessionId: string, data: string): boolean {
  const session = sessions.get(sessionId)
  if (!session) return false
  return writeInputToSession(session, data)
}

/**
 * Submit a full user message (bracketed paste + quiet-window gated CR).
 */
export function submitText(sessionId: string, text: string, submissionId?: string, context?: unknown): void {
  const session = sessions.get(sessionId)
  if (!session) return
  submitTextToSession(session, text, submissionId, context)
}

/**
 * Resize PTY terminal.
 */
export function resizeTerminal(sessionId: string, cols: number, rows: number): void {
  const session = sessions.get(sessionId)
  if (!session) return
  resizeSessionTerminal(session, cols, rows)
}

// ---------------------------------------------------------------------------
// MCP call management (Server → Electron → Server)
// ---------------------------------------------------------------------------

/**
 * Send an MCP tool call to the client host via WebSocket. Resolves when it
 * responds (or rejects on timeout/denial).
 */
export function sendMcpCall(
  sessionId: string,
  toolName: string,
  input: Record<string, unknown>,
  signal?: AbortSignal,
  requestId?: string,
): Promise<unknown> {
  const session = sessions.get(sessionId)
  if (!session) return Promise.reject(new Error(`Session ${sessionId} not found`))
  return sendMcpCallToSession(session, toolName, input, signal, requestId)
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function cleanupSession(sessionId: string): void {
  const session = sessions.get(sessionId)
  if (!session) return

  session.outputDebounce?.dispose()
  session.jsonlWatcher?.stop()
  session.segmentPump?.stop()
  session.statusLineWatcher?.stop()
  // Reject this session's in-flight MCP calls so their promises + any
  // long-lived SSE stream/heartbeat (interactive tools never time out) don't
  // leak after the session is gone.
  rejectPendingForSession(sessionId, 'Session destroyed')
  // Normal exit/finalize: no MCP stream or undelivered tools/list_changed flag
  // may outlive the session (destroySession covers only explicit teardown).
  closeToolNotificationStream(sessionId)
  // Tear down the per-session MITM proxy (idempotent).
  if (session.streamingProxy) {
    void session.streamingProxy.stop().catch(() => {
      /* swallow */
    })
    session.streamingProxy = undefined
  }
  sessions.delete(sessionId)
  clearInputThrottle(sessionId)
  forgetSwitchTurn(sessionId)
  closeTerminalQueue(session)
  sessionCliControl(session)?.close()
  clearSessionInputState(session)
  closeTerminalCommands(session)
  // Don't delete settingsDir — keep it so --continue can find conversation history.
  // The dir is in /tmp and gets cleaned on reboot anyway.
  broadcastSessionCount()
}

function cleanupSessionDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch (err) {
    warnLog('Failed to cleanup session dir', { dir, error: String(err) })
  }
}

function broadcastSessionCount(): void {
  eventBus.emit('terminal:sessions', { count: sessions.size })
}

// ---------------------------------------------------------------------------
// Elicitation handling (resolving pending elicitation from Electron)
// ---------------------------------------------------------------------------

/**
 * Resolve a pending elicitation for a session.
 * Called when Electron sends elicitation:response.
 */
export function handleElicitationResponse(
  sessionId: string,
  requestId: string,
  action: 'accept' | 'deny' | 'dismiss',
  content?: Record<string, unknown>,
): void {
  const session = sessions.get(sessionId)
  if (!session) return

  const pending = session.pendingElicitations.get(requestId)
  if (!pending) {
    warnLog('Elicitation response for unknown requestId', { sessionId, requestId })
    return
  }

  session.pendingElicitations.delete(requestId)

  if (pending.deferred) {
    // HTTP already answered; inject the user's real reply as a normal follow-up
    // through the same serialized clear/paste/Enter path as every other submit.
    if (session.pty) {
      let text: string
      if (action === 'accept' && content) {
        const parts = Object.values(content).filter((v) => typeof v === 'string' && v.trim().length > 0) as string[]
        text = parts.length > 0 ? parts.join(' ') : JSON.stringify(content)
      } else if (action === 'dismiss' || action === 'deny') {
        text = `[User dismissed the question]`
      } else {
        text = '(User accepted without details)'
      }
      // The PTY may have exited between the guard and here (session died while
      // the user was answering) — a write to a dead pty can throw synchronously.
      try {
        submitTextToSession(session, text)
      } catch (err) {
        warnLog('Elicitation PTY write failed (session likely exited)', {
          sessionId,
          requestId,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }
    eventBus.emit('elicitation:resolved', { sessionId, requestId, action })
    debugLog('Elicitation deferred→PTY delivery', { sessionId, requestId, action })
    return
  }

  pending.resolve({ action, content })
  eventBus.emit('elicitation:resolved', { sessionId, requestId, action })
  debugLog('Elicitation resolved', { sessionId, requestId, action })
}

// ---------------------------------------------------------------------------
// Agent tree management
// ---------------------------------------------------------------------------

/**
 * Register a child session under a parent (agent/teammate spawn).
 */
export function registerChildSession(parentSessionId: string, childSessionId: string): void {
  const parent = sessions.get(parentSessionId)
  if (parent) {
    parent.childSessions.push(childSessionId)
    eventBus.emit('session:tree-updated', { parentSessionId, childSessionId })
  }
}

/** Delete only data resolved inside the authenticated caller's token namespace. */
export async function deleteSessionByConversationId(
  conversationId: string,
  user: string,
  tokenId: string,
): Promise<void> {
  function refuse(): never {
    warnLog('Session data deletion refused: conversation not owned by caller', { conversationId, user })
    throw new ConversationDeletionError('not-found', 'Conversation not found in caller token namespace')
  }
  // Token IDs come from randomUUID(). A fixed-length ID makes the project
  // separator unambiguous; accepting a shortened ID could match another token.
  if (
    !tokenId ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(tokenId) ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(conversationId)
  )
    refuse()
  const basePath = path.resolve(SESSIONS_BASE)
  const isPlainDirectory = (dir: string): boolean => {
    try {
      const stat = fs.lstatSync(dir)
      return stat.isDirectory() && !stat.isSymbolicLink()
    } catch {
      return false
    }
  }
  if (!isPlainDirectory(basePath)) refuse()
  const tokenPaths = fs.readdirSync(basePath, { withFileTypes: true }).flatMap((entry) => {
    if (!entry.isDirectory()) return []
    if (entry.name !== tokenId) {
      if (!entry.name.startsWith(`${tokenId}-`)) return []
      const suffix = entry.name.slice(tokenId.length + 1)
      // Match only outputs of sanitizeDirName, including an underscore cut at
      // the 80-character limit. The sentinel prevents trimming that underscore.
      const canonical = sanitizeDirName(suffix.length === 80 ? `${suffix}x` : suffix)
      if (suffix.length > 80 || canonical !== suffix) return []
    }
    const tokenPath = path.join(basePath, entry.name)
    return isPlainDirectory(tokenPath) ? [tokenPath] : []
  })
  const meta = readArchiveMeta(conversationId)
  let target: { settingsDir: string; jsonlPath: string } | undefined
  // Root names may be inspected, but only caller-owned directories are entered.
  for (const tokenPath of tokenPaths) {
    for (const entry of fs.readdirSync(tokenPath, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const settingsDir = path.join(tokenPath, entry.name)
      if (!isPlainDirectory(settingsDir)) continue
      // The CLI's own folder: a long path is cut and hashed (native-paths).
      const projectDir = slugDirOf(settingsDir)
      const slug = path.basename(projectDir)
      const jsonlPath = path.join(projectDir, `${conversationId}.jsonl`)
      // The server-written archive slug preserves legitimate deletion after CLI
      // expiry. An absent namespace or conflicting archive ownership fails closed.
      if (meta && meta.slug !== slug) continue
      // A deletion that failed part-way left its mark: the repeat finishes it.
      const marked = fs.existsSync(path.join(settingsDir, deletionMark(conversationId)))
      if (meta?.slug === slug || marked || (isPlainDirectory(projectDir) && fs.existsSync(jsonlPath))) {
        target = { settingsDir, jsonlPath }
        break
      }
    }
    if (target) break
  }
  if (!target) refuse()
  await waitForEndingSessions(tokenId, conversationId)
  debugLog('Deleting session data', { conversationId, settingsDir: target.settingsDir, user })
  // A multi-engine conversation: every segment's directory, native transcript
  // and archive go too (only directories under this token's session root).
  const tokenRoots = tokenPaths.map((p) => path.resolve(p))
  const owned = (dir: string) => tokenRoots.some((root) => isWithin(root, dir))
  // What an engine keeps of these native conversations outside the session
  // directories, while each directory still holds the driver's own record.
  const natives = [
    { dir: target.settingsDir, id: conversationId },
    ...(manifestLayout(target.settingsDir)?.segments ?? []).flatMap((segment) =>
      segment.nativeId ? [{ dir: segment.settingsDir, id: segment.nativeId }] : [],
    ),
  ].filter(({ dir }) => owned(dir))
  // From here until the files are gone no session may open this conversation
  // (createSession checks the mark), and one being opened stops the deletion.
  const keys = [...new Set([conversationId, ...natives.map(({ id }) => id)])].map((id) => conversationKey(tokenId, id))
  if (keys.some((key) => openingConversations.has(key) || deletingConversations.has(key)))
    throw new ConversationDeletionError('active', 'This conversation is being opened or deleted; try again shortly.')
  for (const key of keys) deletingConversations.add(key)
  try {
    // Every step can be repeated, and what lets a repeat find the
    // conversation goes last: the session directory with its deletion mark
    // (written first), the manifest naming the segments, the transcript and
    // the archive. A deletion that fails at any step leaves the conversation
    // findable, and its repeat removes the rest.
    const mark = path.join(target.settingsDir, deletionMark(conversationId))
    fs.writeFileSync(mark, '')
    // Engines first: a driver acts only while its own record is still in
    // the session directory.
    for (const driver of engineDrivers()) for (const { dir, id } of natives) await driver.forgetNative?.(dir, id)
    const ids = new Set([conversationId, ...natives.map(({ id }) => id)])
    await purgePromptHistory(ids)
    // Repair backups, subagent transcripts, the CLI's session-env and team.
    for (const { dir, id } of natives) await removeNativeTraces(dir, id)
    // Selections and notices are kept by the logical id or by a native one.
    for (const id of ids) forgetModelSelection(id)
    for (const id of ids) forgetEffortSelection(id)
    forgetModelSwitchNotes(ids)
    for (const driver of engineDrivers()) driver.forgetConversation?.(tokenId, conversationId)
    // Segments, unified log and, last of them, the manifest.
    deleteConversationFiles(target.settingsDir, (dir) => owned(dir) && isPlainDirectory(path.resolve(dir)))
    // Do not follow a project-directory link even when an archive identified ownership.
    const projectDir = path.dirname(target.jsonlPath)
    if (isPlainDirectory(projectDir)) {
      fs.rmSync(target.jsonlPath, { force: true })
      forgetDigest(target.jsonlPath)
      if (fs.readdirSync(projectDir).length === 0) fs.rmdirSync(projectDir)
    }
    dropArchivedTranscript(conversationId)
    for (const entry of fs.readdirSync(target.settingsDir)) {
      const file = path.join(target.settingsDir, entry)
      if (file !== mark) fs.rmSync(file, { recursive: true, force: true })
    }
    fs.rmSync(mark, { force: true })
    fs.rmdirSync(target.settingsDir)
  } finally {
    for (const key of keys) deletingConversations.delete(key)
  }
}

/** Marks a session directory whose conversation is being deleted. */
function deletionMark(conversationId: string): string {
  return `.bridge-deleting-${conversationId}`
}

/** Case-insensitive where the file system is (path.relative on Windows). */
function isWithin(root: string, dir: string): boolean {
  const relative = path.relative(root, path.resolve(dir))
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

/** How long a deletion waits for the chat's own session to end: the client
 *  ends it right before deleting, and the CLI flushes its transcript on exit. */
export const ENDING_SESSION_WAIT_MS = 20_000
/** An open chat whose end was asked for over its socket may not have been
 *  seen yet when the deletion request arrives on another connection. */
export const END_REQUEST_GRACE_MS = 3_000

async function waitForEndingSessions(tokenId: string, conversationId: string): Promise<void> {
  const matching = () =>
    [...sessions.values()].filter(
      (session) =>
        session.tokenId === tokenId &&
        (session.cliConversationId === conversationId ||
          session.conversationAliases?.includes(conversationId) ||
          session.conversation?.id === conversationId),
    )
  const started = Date.now()
  for (;;) {
    const live = matching()
    if (live.length === 0) return
    const elapsed = Date.now() - started
    const ending = live.every((session) => session.teardown)
    if (elapsed >= ENDING_SESSION_WAIT_MS || (!ending && elapsed >= END_REQUEST_GRACE_MS))
      throw new ConversationDeletionError(
        'active',
        'This conversation is open in a chat; close the chat and try again.',
      )
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

/**
 * Build the session tree for a token ID (for sidebar display).
 */
export function getSessionTree(tokenId: string): import('./types').TreeNode[] {
  const userSessions = [...sessions.values()].filter((s) => s.tokenId === tokenId)
  const roots = userSessions.filter((s) => !s.parentSessionId)

  function buildNode(session: PtySession): import('./types').TreeNode {
    const children = session.childSessions
      .map((id) => sessions.get(id))
      .filter((s): s is PtySession => !!s)
      .map(buildNode)

    const folder = xbasename(session.cwd)
    return {
      id: session.id,
      type: session.isSubAgent ? 'agent' : 'session',
      label: session.isSubAgent ? `Agent (${folder})` : `#${session.inputCount} ${folder || 'session'}`,
      status: session.state === 'running' ? 'active' : session.state === 'exited' ? 'exited' : 'idle',
      cwd: session.cwd,
      children,
      parentId: session.parentSessionId || undefined,
      folderName: folder || undefined,
      sessionTitle: session.sessionTitle || undefined,
    }
  }

  return roots.map(buildNode)
}
