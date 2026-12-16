import type { PtySession } from '../types/pty'
import { registeredTimers } from '../utils/registered-timers'
import { onInputActivity } from './input-activity'

const { setTimeout, clearTimeout } = registeredTimers('input.ready-deadline')

/** Activity can change readiness; elapsed time only bounds a pending wait. */
export function untilInputReady(session: PtySession, limitMs: number, ready: () => boolean): Promise<void> {
  if (session.state !== 'running' || ready()) return Promise.resolve()
  return new Promise((resolve) => {
    let finished = false
    let unsubscribe = () => {}
    let exit: { dispose(): void } | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = () => {
      if (finished) return
      finished = true
      unsubscribe()
      exit?.dispose()
      clearTimeout(timer)
      resolve()
    }
    const check = () => {
      if (session.state !== 'running' || ready()) finish()
    }
    unsubscribe = onInputActivity(session, check)
    exit = session.pty.onExit(finish)
    timer = setTimeout(finish, limitMs)
  })
}
