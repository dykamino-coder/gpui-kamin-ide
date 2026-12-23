import { warnLog } from '../logging'
import { registeredTimers } from '../utils/registered-timers'
import { runtimeCounter } from '../utils/runtime-counters'
import { SERVER_CLOSING, serverClosing } from '../server/closing'

const timers = registeredTimers('session.startup-deadline')
// The existing resume-lock safety budget also bounds the work owning that lock.
export const SESSION_STARTUP_MS = 30_000
let pending = 0
let expired = 0
let cancelled = 0
runtimeCounter('sessions.starting', () => pending)
runtimeCounter('sessions.startExpired', () => expired)
runtimeCounter('sessions.startCancelled', () => cancelled)

export function startupScope(parent?: AbortSignal) {
  const controller = new AbortController()
  const signal = controller.signal
  const abort = () => controller.abort(parent?.reason)
  if (parent?.aborted) abort()
  else parent?.addEventListener('abort', abort, { once: true })
  pending++
  const timer = timers.setTimeout(() => {
    expired++
    controller.abort(new Error('Session startup timed out. Retry opening the chat.'))
  }, SESSION_STARTUP_MS)
  let disposed = false
  return {
    signal,
    abort: () => {
      if (!signal.aborted) cancelled++
      controller.abort(new Error('Session startup cancelled. Retry opening the chat.'))
    },
    dispose: () => {
      if (disposed) return
      disposed = true
      timers.clearTimeout(timer)
      parent?.removeEventListener('abort', abort)
      pending--
    },
  }
}

/** Stop waiting and unwinding ownership even when a dependency ignores cancellation.
 * A late resource can be reclaimed without letting its caller continue startup. */
export async function startupStep<T>(
  signal: AbortSignal | undefined,
  phase: string,
  run: () => T | PromiseLike<T>,
  late?: (value: T) => void | Promise<void>,
): Promise<T> {
  signal?.throwIfAborted()
  if (!signal) return run()
  return new Promise<T>((resolve, reject) => {
    let finished = false
    const abort = () => {
      if (finished) return
      finished = true
      signal.removeEventListener('abort', abort)
      const reason = signal.reason instanceof Error ? signal.reason.message : 'Session startup cancelled'
      reject(new Error(`${phase}: ${reason}`))
    }
    signal.addEventListener('abort', abort, { once: true })
    Promise.resolve()
      .then(() => {
        signal.throwIfAborted()
        return run()
      })
      .then(
        (value) => {
          if (finished) {
            void Promise.resolve()
              .then(() => late?.(value))
              .catch((error) => warnLog('Undoing a late startup step failed', { err: String(error) }))
            return
          }
          finished = true
          signal.removeEventListener('abort', abort)
          resolve(value)
        },
        (error) => {
          if (finished) return
          finished = true
          signal.removeEventListener('abort', abort)
          reject(error)
        },
      )
  })
}

export async function withSessionStartup<T>(parent: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>) {
  if (serverClosing()) throw new Error(SERVER_CLOSING)
  const scope = startupScope(parent)
  try {
    return await run(scope.signal)
  } finally {
    scope.dispose()
  }
}
