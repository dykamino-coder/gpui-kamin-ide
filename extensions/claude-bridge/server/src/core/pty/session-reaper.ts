// ============================================================================
// PTY Session Reaper — cleans up idle/dead sessions
// ============================================================================

import { eventBus } from '../events/bus'
import { lifecycleLog } from '../logging/lifecycle'
import { debugLog, warnLog } from '../logging'
import { destroySession } from './session-core'
import { mcpTasks } from './mcp-tasks'
import { hasInflightMcpCall } from './session-mcp-call'
import { sessionWork } from './session-work'
import type { SessionUse } from './session-use'
import type { PtySession, SessionAgentInput } from '../types/pty'
import { followSessionPolicies, sessionDeadline } from './session-policy'
import { errorText } from '@kamin/bridge-contracts/error-text'

// ---------------------------------------------------------------------------
// Constants (exported so unit tests can assert against them without
// duplicating magic numbers).
// ---------------------------------------------------------------------------

export const STARTUP_TIMEOUT_MS = 60_000 // kill if stuck starting for 60s
export const DEFAULT_IDLE_TIMEOUT_MIN = 30 // 30 min default idle timeout
export const DEFAULT_MAX_LIFETIME_MIN = 1440 // 24h max lifetime
// Sub-agent idle window. Used to be 2 min, which silently killed sub-
// agents in the middle of long Bash/Grep tool calls — `lastActivityAt`
// only updates on MCP send/receive, so a single `npm install` inside a
// sub-agent looked like dead-air to the reaper. The inflight-MCP guard
// in `decideReap()` is the primary defence, this window is the upper
// bound when no MCP call is pending (waiting on the model itself).
export const SUB_AGENT_IDLE_TIMEOUT_MS = 10 * 60_000 // 10 min

// ---------------------------------------------------------------------------
// Reaper state
// ---------------------------------------------------------------------------

let stopPolicies: (() => void) | undefined

/**
 * Start the session reaper (call once at server startup).
 * Each session has an expiry; protected work waits for its state change.
 */
export function startSessionReaper(): void {
  if (stopPolicies) return
  lifecycleLog('server_start')
  stopPolicies = followSessionPolicies((session) =>
    sessionDeadline(session.id, 'core.pty.session-reaper', (now) => reapSession(session, now)),
  )
}

/**
 * Stop the session reaper (call on shutdown).
 */
export function stopSessionReaper(): void {
  if (stopPolicies) {
    lifecycleLog('server_shutdown', { reason: 'shutdown' })
    stopPolicies()
    stopPolicies = undefined
  }
}

/**
 * Pure decision function. Returns the reap reason (or `null` to keep)
 * for a single session given the current clock. Extracted so unit
 * tests can drive every branch without spinning up a real PTY.
 */
export type ReapReason = 'startup_timeout' | 'idle_timeout' | 'max_lifetime' | null

export interface ReapableSession extends SessionUse {
  state: string
  mcpEndpoint?: { id: string }
  isSubAgent?: boolean
  agentInput?: SessionAgentInput
}

export function decideReap(
  session: ReapableSession,
  now: number,
  hasInflightCall: (sessionId: string) => boolean = hasInflightMcpCall,
): ReapReason {
  const ageMs = now - session.createdAt.getTime()
  const idleMs = now - session.lastActivityAt.getTime()

  if (session.state === 'starting' && ageMs > STARTUP_TIMEOUT_MS) return 'startup_timeout'
  if (session.state === 'exited' || session.state === 'exiting') return null

  // A model turn outlives its individual tools. Use the driver's turn boundary,
  // including queued submissions, rather than treating the gaps as idle time.
  const work = sessionWork(session as PtySession)
  if (work === 'turn' || work === 'submission') return null

  // A pending MCP call means the session is actively running a tool
  // (Bash/Grep/etc.) — `lastActivityAt` doesn't tick during execution,
  // so without this guard a 5-min build inside a sub-agent would be
  // killed at the 10-min sub-agent ceiling, or a 35-min `podman build`
  // in the main session would die at the 30-min idle limit.
  if (hasInflightCall(session.id) || (session.mcpEndpoint && mcpTasks.hasWorkingOwner(session.mcpEndpoint.id)))
    return null

  const maxLifetimeMs = DEFAULT_MAX_LIFETIME_MIN * 60_000
  if (ageMs > maxLifetimeMs) return 'max_lifetime'
  if (session.consoleVisible) return null

  const idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MIN * 60_000
  const effectiveIdleMs = session.isSubAgent ? SUB_AGENT_IDLE_TIMEOUT_MS : idleTimeoutMs
  if (idleMs > effectiveIdleMs) return 'idle_timeout'

  return null
}

function nextDeadline(session: ReapableSession): number {
  const started = session.createdAt.getTime()
  if (session.state === 'starting') return started + STARTUP_TIMEOUT_MS + 1
  const lifetime = started + DEFAULT_MAX_LIFETIME_MIN * 60_000 + 1
  if (session.consoleVisible) return lifetime
  const idle = session.isSubAgent ? SUB_AGENT_IDLE_TIMEOUT_MS : DEFAULT_IDLE_TIMEOUT_MIN * 60_000
  return Math.min(lifetime, session.lastActivityAt.getTime() + idle + 1)
}

function reapSession(session: PtySession, now: number): number | undefined {
  // Per-session isolation: destroySession() runs a cleanup chain that could
  // throw for ONE session (a bad watcher/hook teardown). Without this, the throw
  // would abort the whole sweep (every remaining session skipped that tick) — so
  // catch + continue so one bad session can't stall reaping the rest.
  try {
    const reason = decideReap(session, now)
    if (!reason) {
      if (session.state === 'exited' || session.state === 'exiting') return
      const due = nextDeadline(session)
      // An expired but protected session waits for turn/tool completion.
      return due > now ? due : undefined
    }
    debugLog('Reaping session', {
      sessionId: session.id,
      reason,
      ageMs: now - session.createdAt.getTime(),
      idleMs: now - session.lastActivityAt.getTime(),
      isSubAgent: session.isSubAgent,
    })
    eventBus.emit('session:reaped', { sessionId: session.id, reason })
    destroySession(session.id, reason)
  } catch (err) {
    warnLog('Reap failed for session', {
      sessionId: session.id,
      error: errorText(err),
    })
  }
}
