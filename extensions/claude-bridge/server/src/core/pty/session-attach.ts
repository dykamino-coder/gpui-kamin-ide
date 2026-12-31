// A client's socket leaving a live session and coming back to it.
import type { WebSocket as WS } from 'ws'
import type { PtySession } from '../types/pty'
import { debugLog } from '../logging'
import { lifecycleLog } from '../logging/lifecycle'
import { registeredTimers } from '../utils/registered-timers'
import { replayConsole } from './console-replay'
import { holdForPerson } from './mcp-call-report'
import { watchAbsence } from './session-absence'
import { notifySessionAttachmentChanged } from './session-input-coordinator'
import { endAbandonedSession, replayReattachedSession } from './session-reattach-replay'
import { sessions } from './session-registry'
import { showConsole } from './session-use'
import { destroySession } from './session-teardown'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.session-attach')

// How long a session survives after its client WS drops without an explicit
// session:end. Killing the CLI the instant the socket closed is what used to
// corrupt conversation JSONL (mid-write kill + instant-reconnect double writer) — see task #44.
export function detachGraceMs(): number {
  return Number(process.env.OCB_DETACH_GRACE_MS || 10 * 60 * 1000)
}

/**
 * Client WS dropped without an explicit session:end — keep the CLI alive for
 * a grace window awaiting reattach (network blip, app restart). A chat that works
 * with nobody there ends sooner, after `allowed` (session-absence.ts). The reaper
 * still covers long-abandoned sessions.
 */
export function detachSession(sessionId: string, allowed?: number): void {
  const session = sessions.get(sessionId)
  if (!session) return
  if (session.state !== 'running') {
    destroySession(sessionId, 'detach_not_running')
    return
  }
  if (session.detachGraceTimer) return // already detached

  const graceMs = detachGraceMs()
  lifecycleLog('session_detach', { sessionId, graceMs })
  session.outputDebounce?.reset()
  session.detachedAt = new Date()
  showConsole(session, false)
  watchAbsence(session, allowed)
  notifySessionAttachmentChanged(session)
  holdForPerson(session)
  session.detachGraceTimer = setTimeout(() => {
    debugLog('Detach grace expired — settling its client calls, then destroying the session', { sessionId })
    endAbandonedSession(session, graceMs, () => destroySession(sessionId, 'detach_grace'))
  }, graceMs)
  debugLog('Session detached (client WS closed), awaiting reattach', { sessionId, graceMs })
}

/** Bind a fresh client WS to a live session after a network blip.
 * Send paths read session.ws dynamically. Replay outstanding state and
 * nudge the CLI to repaint the terminal for the new client.
 */
export function reattachSession(session: PtySession, ws: WS): void {
  lifecycleLog('session_reattach', { sessionId: session.id })
  if (session.detachGraceTimer) {
    clearTimeout(session.detachGraceTimer)
    session.detachGraceTimer = null
  }
  session.outputDebounce?.reset()
  session.detachedAt = null
  if (session.ws !== ws) showConsole(session, false)
  session.ws = ws
  replayReattachedSession(session)

  // Instant console restore: the client's xterm parses the buffered raw output
  // into the current screen at once; the repaint refreshes it a moment later.
  replayConsole(session, 'reconnect')

  debugLog('Session reattached to new client WS', { sessionId: session.id })
}
