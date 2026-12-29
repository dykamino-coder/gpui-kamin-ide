import { NativeStoreBusy } from '../conversation/continuation'
import { registeredTimers } from '../utils/registered-timers'
import { warnLog } from '../logging'

const { setTimeout } = registeredTimers('core.pty.antigravity-busy')

export function isBusy(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'SQLITE_BUSY'
}

/** SQLite is opened with timeout zero. Every attempt closes the connection
 * before the pause. Never resume the old CLI with a pending model marker. */
export async function retryBusy<T>(work: () => T, rollback = false): Promise<T> {
  const end = Date.now() + 5000
  let warned = false
  for (;;) {
    try {
      return work()
    } catch (error) {
      if (!isBusy(error)) throw error
      if (Date.now() >= end) {
        if (!rollback)
          throw new NativeStoreBusy('Antigravity history is busy. Wait for the other writer and retry.', {
            cause: error,
          })
        if (!warned) warnLog('Antigravity history still busy; retrying pending rollback')
        warned = true
      }
      await new Promise((resolve) => setTimeout(resolve, warned ? 1000 : 250))
    }
  }
}
