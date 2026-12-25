import type { PtySession } from '../types/pty'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.prompt-wait')

const waiters = new WeakMap<PtySession, Set<() => void>>()
const ended = new WeakSet<PtySession>()

export function promptClosed(session: PtySession): boolean {
  return ended.has(session)
}

export function acceptsInput(session: PtySession): boolean {
  return session.state === 'running' && !promptClosed(session)
}

// Wait for a new observation even when the previous prompt was ready.
// The caller must recheck ownership and live work after waking.
export function nextPrompt(session: PtySession, timeoutMs: number): Promise<void> {
  if (ended.has(session)) return Promise.resolve()
  const pending = waiters.get(session) ?? new Set<() => void>()
  waiters.set(session, pending)
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer)
      pending.delete(finish)
      if (!pending.size) waiters.delete(session)
      resolve()
    }
    const timer = setTimeout(finish, timeoutMs)
    timer.unref?.()
    pending.add(finish)
  })
}

export function signalPrompt(session: PtySession): void {
  waiters.get(session)?.forEach((finish) => finish())
}

export function closePrompt(session: PtySession): void {
  ended.add(session)
  signalPrompt(session)
}
