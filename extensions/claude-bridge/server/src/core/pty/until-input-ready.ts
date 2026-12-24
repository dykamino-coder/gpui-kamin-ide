import type { PtySession } from '../types/pty'
import { registeredTimers } from '../utils/registered-timers'
import { onInputActivity } from './input-activity'

const { setTimeout, clearTimeout } = registeredTimers('input.ready-deadline')

/** Activity can change readiness; elapsed time only bounds a pending wait. */
export function untilInputReady(
  session: PtySession,
  limitMs: number,
  ready: () => boolean,
  options: { requireReady?: boolean; signal?: AbortSignal } = {},
): Promise<void> {
  if (options.signal?.aborted) return Promise.reject(options.signal.reason)
  if (session.state !== 'running')
    return options.requireReady
      ? Promise.reject(new Error('Session exited before becoming ready. Retry the chat.'))
      : Promise.resolve()
  if (ready()) return Promise.resolve()
  return new Promise((resolve, reject) => {
    let finished = false
    let unsubscribe = () => {}
    let exit: { dispose(): void } | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (error?: Error) => {
      if (finished) return
      finished = true
      unsubscribe()
      exit?.dispose()
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', abort)
      if (error && options.requireReady) reject(error)
      else resolve()
    }
    // The signal knows why: a start that ran out of time is not a cancelled one.
    const abort = () =>
      finish(
        options.signal?.reason instanceof Error
          ? options.signal.reason
          : new Error('Session wake cancelled. Retry the chat.'),
      )
    const exited = () => finish(new Error('Session exited before becoming ready. Retry the chat.'))
    const check = () => {
      if (session.state !== 'running') exited()
      else if (ready()) finish()
    }
    unsubscribe = onInputActivity(session, check)
    exit = session.pty.onExit(exited)
    if (finished) {
      exit.dispose()
      return
    }
    options.signal?.addEventListener('abort', abort, { once: true })
    timer = setTimeout(() => finish(new Error('Session wake timed out waiting for input. Retry the chat.')), limitMs)
    if (options.signal?.aborted) abort()
    else check()
  })
}
