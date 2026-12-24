// Ending a session: the kill, the window its own SessionEnd still resolves in,
// and the one finalizer every path funnels into.
import type { PtySession } from '../types/pty'
import { eventBus } from '../events/bus'
import { debugLog, infoLog } from '../logging'
import { lifecycleLog, type DestroyReason } from '../logging/lifecycle'
import { cancelSessionLocalExecs } from '../hooks/dispatcher'
import { clearHookNotices, flushHookNotices } from '../hooks/hook-notices'
import { clearSession as clearHookSession } from '../hooks/registry'
import {
  completeSessionEnd,
  isProcessContinuityStop,
  sessionClosing,
  startBridgeSessionEnd,
} from '../hooks/session-end'
import { registeredTimers } from '../utils/registered-timers'
import { recordCompactLink } from './compact-links'
import { closeToolNotificationStream } from './mcp-tool-notify'
import { disposePtyWork } from './pty-work'
import { archiveSession } from './session-archive'
import { closeConversationIdentity } from './session-conversation-identity'
import { closeSessionQueues } from './session-exit-queue'
import { clearInputThrottle, sendToClient } from './session-io'
import { rejectPendingForSession } from './session-mcp-call'
import { sessions } from './session-registry'
import { resolveNewestInChain } from './session-resume-helpers'
import { KILL_ESCALATE_MS, killPtyAndWait } from './session-stop'
import { forgetSwitchTurn } from './switch-turn'
import { forgetUserStatusLine } from './user-statusline'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.session-teardown')

/** How long an exiting session stays resolvable for its own SessionEnd relay.
 *  Deliberately short: it only has to outlive the CLI's own exit dispatch, and
 *  SIGKILL escalation plus the PTY exit event normally close it sooner. */
const TEARDOWN_GRACE_MS = 5000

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

  // Failed registration can precede driver exit wiring; restart suppresses it. Finalize this instance.
  session.teardown.timer = setTimeout(() => finalizeTeardownFor(session, 'timeout', -1), TEARDOWN_GRACE_MS)
  void killPtyAndWait(session, {
    onExit:
      session.isRestarting || reason === 'startup_failed'
        ? (code) => finalizeTeardownFor(session, 'pty-exit', code)
        : undefined,
  })
  // The watcher has stopped, and a CLI on its way out may still finish a new
  // file of the chain. Without this look after its death that link was lost
  // and the next resume took the older id, leaving a hole in the chat.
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
  // A copy of the transcript on the way out: a conversation nobody opens again
  // is never copied by a resume, and the CLI's own cleanup would take it away
  // together with the chance to resume it (INC-2026-0054).
  void archiveSession(session)
  const complete = () => {
    // Recording the outcome may fail (a full disk): the release below must not.
    let outcome: ReturnType<typeof completeSessionEnd> = 'error'
    try {
      flushHookNotices(session)
      outcome = completeSessionEnd(session)
    } catch (error) {
      console.warn('Could not record the SessionEnd outcome', sessionId, error)
    }
    closeSessionQueues(session)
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
      parentSessionId: session.parentSessionId,
      tokenId: session.tokenId,
      userName: session.userName,
      exitCode,
    })
  }
  const delivery = startBridgeSessionEnd(session, reason)
  if (delivery) void delivery.then(complete)
  else complete()
}

function cleanupSession(sessionId: string): void {
  const session = sessions.get(sessionId)
  if (!session) return

  closeConversationIdentity(session)
  disposePtyWork(session.pty)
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
  closeSessionQueues(session)
  // Don't delete settingsDir — keep it so --continue can find conversation history.
  // The dir is in /tmp and gets cleaned on reboot anyway.
  eventBus.emit('terminal:sessions', { count: sessions.size })
}
