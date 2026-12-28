import { warnLog } from '../logging'

/** Start every restoration immediately, and wait for all of them before respawn. */
export async function rollbackRestart(steps: Record<string, (() => unknown) | undefined>): Promise<void> {
  await Promise.all(
    Object.entries(steps).map(async ([step, undo]) => {
      try {
        await undo?.()
      } catch (error) {
        warnLog('Restart rollback failed', { step, error: String(error) })
      }
    }),
  )
}
