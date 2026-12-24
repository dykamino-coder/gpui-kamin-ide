// A restart that cannot leave the chat without an engine.
import type { PtySession } from '../types/pty'
import { warnLog } from '../logging'
import { registeredTimers } from '../utils/registered-timers'
import { RestartFailedError } from './session-restart-error'

const { setTimeout } = registeredTimers('core.pty.session-restore')

const RESTORE_ATTEMPTS = 3
const RESTORE_RETRY_MS = 250

/** The model and effort a restart launches with (an engine driver's
 *  `changeSettings` outcome); null: the engine's own default. */
export interface RestartSettings {
  model: string | null
  effort: string | null
  reason?: 'model' | 'effort'
}

/** Start with the new settings, or with the previous ones when that fails. */
export async function startOrRestore(
  start: (settings: RestartSettings) => Promise<PtySession>,
  settings: RestartSettings,
  previous: RestartSettings,
  undo: () => void = () => {},
): Promise<PtySession> {
  try {
    return await start(settings)
  } catch (error) {
    undo()
    // The old CLI is already gone (one writer per transcript): the chat must
    // not stay without one. The last working settings are retried, spaced out,
    // before the failure is reported with no live session.
    let restored: PtySession | null = null
    for (let attempt = 0; attempt < RESTORE_ATTEMPTS && !restored; attempt++) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, RESTORE_RETRY_MS * attempt))
      restored = await start(previous).catch((restoreError: unknown) => {
        warnLog('Restart: restoring the previous settings failed', {
          attempt: attempt + 1,
          error: restoreError instanceof Error ? restoreError.message : String(restoreError),
        })
        return null
      })
    }
    throw new RestartFailedError(error instanceof Error ? error.message : String(error), restored)
  }
}
