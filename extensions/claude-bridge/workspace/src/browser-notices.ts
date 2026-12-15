import type { OwnedNoticeHost } from '../../extension/src/main/notifications/owned-notices.js'

export type BrowserEffect = (operation: string, payload: unknown, signal?: AbortSignal) => Promise<unknown>

/** A question replaces its previous shortcut. Timed notices are independent. */
export function browserNotices(target: () => BrowserEffect | undefined): OwnedNoticeHost {
  const pending = new Map<AbortController, string>()
  return {
    async show(text, { owner, severity: level = 'info', durationMs }, ...actions) {
      const deliver = target()
      if (!deliver) return undefined
      if (!durationMs) for (const [controller, key] of pending) {
        if (key === owner) controller.abort()
      }
      const controller = new AbortController()
      pending.set(controller, owner)
      try {
        const shortcut = actions.length === 1 && actions[0] === 'Open'
        const result = await deliver('message', { level, text, actions, durationMs, shortcut }, controller.signal)
        return typeof result === 'string' && actions.includes(result) && !controller.signal.aborted ? result : undefined
      } catch (error) {
        if (!controller.signal.aborted) console.error('[browser environment] Could not deliver owned notice', error)
        return undefined
      } finally {
        pending.delete(controller)
      }
    },
    close(owner) {
      for (const [controller, key] of pending) {
        if (key === owner || key.startsWith(owner + '/')) controller.abort()
      }
    },
  }
}
