// Stopping a session another one replaces: a settings restart or an engine switch.
import type { PtySession } from '../types/pty'
import { debugLog } from '../logging'
import { cancelSessionLocalExecs } from '../hooks/dispatcher'
import { clearHookNotices } from '../hooks/hook-notices'
import { clearSession as clearHookSession } from '../hooks/registry'
import { completeSessionEnd, forgetSessionHooks, sessionClosing, startBridgeSessionEnd } from '../hooks/session-end'
import { archiveSession } from './session-archive'
import { sessions } from './session-registry'
import { killPtyAndWait } from './session-stop'
import { settleSwitchNotices } from './switch-notices'

/** Instances an engine switch is stopping; they release the held summary. */
const retiring = new WeakSet<PtySession>()

/** Whether an engine switch has begun to stop this instance. */
export const isRetiring = (session: PtySession): boolean => retiring.has(session)

/** Stop a session the engine switch replaced. Its transcript is copied up to
 *  the end first; what the dying CLI still writes reaches the unified log
 *  through the pump's last copy (the log skips entries it already has). */
export async function retireSwitchedSession(old: PtySession, options?: { immediate?: boolean }): Promise<void> {
  const t0 = performance.now()
  retiring.add(old)
  try {
    sessionClosing(old, 'engine_switch')
    await killPtyAndWait(old, options)
    finishRetiredSessionHooks(old, 'engine_switch')
  } catch (error) {
    settleSwitchNotices(old.id, sessions.get(old.id) ?? old)
    throw error
  } finally {
    old.segmentPump?.stop()
    void archiveSession(old)
    debugLog('Switched-away engine stopped', { sessionId: old.id, ms: Math.round(performance.now() - t0) })
  }
}

/** The retiring instance owns its receipt. Starting its replacement must not
 * wait for user code; keep the old relay registration alive until settlement. */
export function finishRetiredSessionHooks(session: PtySession, reason: string): void {
  const finish = (): void => {
    completeSessionEnd(session)
    forgetSessionHooks(session)
    // One summary for the switch: the joining engine's set and the leaving
    // engine's SessionEnd outcome, after the switch marker.
    settleSwitchNotices(session.id, sessions.get(session.id) ?? session)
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
