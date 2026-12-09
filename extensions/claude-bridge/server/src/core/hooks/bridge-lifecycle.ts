// Lifecycle events Bridge observes itself for an engine without the native
// callback (hook-capabilities.ts: mode 'bridge'). The driver reports what it
// saw; the map, not the driver, decides which declarations run here. A native
// declaration never has `bridgeHook`, so reporting an event is always safe.
import type { PtySession } from '../pty/types'
import { nativeConversationIdentity } from '../pty/session-conversation-identity'
import { listSession } from './registry'
import { dispatchHook } from './dispatcher'
import { flushHookNotices, queueHookExecutionNotice } from './hook-notices'
import { matcherAccepts } from './tool-names'
import type { HookExecutionResult, HookInputPayload } from './types'
import { stopFailureInput, type TurnEndHook } from './turn-end'

export { turnEndHook } from './turn-end'
export type ObservedLifecycle =
  { event: 'SessionStart'; source: 'startup' | 'resume' | 'clear' | 'compact' } | TurnEndHook

/** A user command must not hold the turn or the start: runs in background,
 * settles once, and reports only a failure (one notice per hook and kind).
 * `null` is a turn end that runs no hook (an interrupted turn). */
export function runObservedLifecycle(session: PtySession, observed: ObservedLifecycle | null): Promise<void> {
  if (!observed) return Promise.resolve()
  const matchValue =
    observed.event === 'SessionStart' ? observed.source : observed.event === 'StopFailure' ? observed.error : ''
  const hooks = listSession(session.id).filter(
    (hook) => hook.bridgeHook && hook.event === observed.event && matcherAccepts(hook.matcher, matchValue),
  )
  if (!hooks.length) return Promise.resolve()
  const payload: HookInputPayload = {
    hook_event_name: observed.event,
    session_id: nativeConversationIdentity(session) ?? session.id,
    cwd: session.cwd,
    ...(observed.event === 'SessionStart'
      ? { source: observed.source }
      : observed.event === 'StopFailure'
        ? stopFailureInput(observed)
        : { stop_hook_active: false }),
  }
  return Promise.all(
    hooks.map(async (hook) => {
      let result: HookExecutionResult
      try {
        result = await dispatchHook(session.id, hook.id, payload, () => session.ws, session.tokenId, {
          cwd: session.cwd,
        })
      } catch (error) {
        result = { stdout: '', stderr: String(error), exitCode: -1, outcome: 'error', durationMs: 0 }
      }
      if (result.outcome === 'success' && result.exitCode === 0) return
      const unknown = result.receipt === 'unacknowledged'
      queueHookExecutionNotice(
        session.id,
        hook,
        unknown ? 'gave no execution receipt' : `failed (${result.outcome})`,
        unknown ? '' : `exit ${result.exitCode} ${result.stderr || result.stdout}`,
      )
      flushHookNotices(session)
    }),
  ).then(() => {})
}
