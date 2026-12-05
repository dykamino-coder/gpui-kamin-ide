// SessionEnd is observable by Bridge even when the native CLI has no callback.
// Keep the authenticated relay alive until its receipt, within the client's
// existing five-second session-end linger window. Never retry a sent command.
import type { PtySession } from '../pty/types'
import { nativeConversationIdentity } from '../pty/session-conversation-identity'
import { listSession } from './registry'
import { dispatchHook } from './dispatcher'
import { queueHookNotices, flushHookNotices } from './hook-notices'

export const BRIDGE_SESSION_END_MS = 4000
const deliveries = new WeakMap<PtySession, Promise<void>>()

/** Undefined keeps the native-only teardown synchronous and unchanged. */
export function startBridgeSessionEnd(session: PtySession, reason: string): Promise<void> | undefined {
  const existing = deliveries.get(session)
  if (existing) return existing
  const hooks = listSession(session.id).filter(
    (h) =>
      h.bridgeHook &&
      h.event === 'SessionEnd' &&
      (!h.matcher || h.matcher === '*' || new RegExp(h.matcher).test(reason)),
  )
  if (!hooks.length) return undefined
  const ws = session.ws
  const pending = new Set(hooks)
  let active = true
  const work = Promise.all(
    hooks.map(async (hook) => {
      const notify = (why: string) => {
        if (!active) return
        queueHookNotices(session.id, session.engine ?? 'claude', [
          {
            event: hook.event,
            source: hook.source,
            matcher: hook.matcher,
            handler: hook.handler,
            reason: why,
          },
        ])
        flushHookNotices(session)
      }
      try {
        const result = await dispatchHook(
          session.id,
          hook.id,
          {
            hook_event_name: 'SessionEnd',
            session_id: nativeConversationIdentity(session) ?? session.id,
            cwd: session.cwd,
            reason,
          },
          ws,
          session.tokenId,
          { cwd: session.cwd },
        )
        if (result.outcome !== 'success' || result.exitCode !== 0)
          notify(`client relay did not complete successfully (${result.outcome}, exit ${result.exitCode})`)
      } catch {
        notify('client relay is unavailable')
      } finally {
        pending.delete(hook)
      }
    }),
  )
  const delivery = new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      for (const hook of pending)
        queueHookNotices(session.id, session.engine ?? 'claude', [
          {
            event: hook.event,
            source: hook.source,
            matcher: hook.matcher,
            handler: hook.handler,
            reason: 'client relay did not acknowledge SessionEnd before session cleanup',
          },
        ])
      flushHookNotices(session)
      active = false
      resolve()
    }, BRIDGE_SESSION_END_MS)
    void work.finally(() => {
      active = false
      clearTimeout(timer)
      resolve()
    })
  })
  deliveries.set(session, delivery)
  return delivery
}
