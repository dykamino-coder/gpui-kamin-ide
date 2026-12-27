import { warnLog } from '../logging'

/** Each independent restoration still runs if another one failed. */
export function rollbackRestart(steps: Record<string, (() => void) | undefined>): void {
  for (const [step, undo] of Object.entries(steps)) {
    try {
      undo?.()
    } catch (error) {
      warnLog('Restart rollback failed', { step, error: String(error) })
    }
  }
}
