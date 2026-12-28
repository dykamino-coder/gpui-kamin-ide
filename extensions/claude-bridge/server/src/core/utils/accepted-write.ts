import { warnLog } from '../logging'
import { registeredTimers } from './registered-timers'

const { setTimeout, clearTimeout } = registeredTimers('core.utils.accepted-write')
const pending = new Map<string, { timer?: ReturnType<typeof setTimeout> }>()

export function cancelWrite(key: string): void {
  const last = pending.get(key)
  if (last?.timer) clearTimeout(last.timer)
  pending.delete(key)
}

/** Retry only the bookkeeping after an accepted action. A later edit or
 * deletion supersedes an older retry. Never retry a turn or a CLI command. */
export async function acceptedWrite(
  key: string,
  write: () => void | Promise<void>,
  abandon?: () => void,
): Promise<void> {
  cancelWrite(key)
  const job: { timer?: ReturnType<typeof setTimeout> } = {}
  pending.set(key, job)
  async function attempt(delay: number): Promise<void> {
    if (pending.get(key) !== job) return
    try {
      await write()
    } catch (error) {
      if (pending.get(key) !== job) return
      if (delay === 1000) warnLog('Cannot save accepted settings. Retrying.', { error: String(error) })
      if (delay <= 16000) {
        job.timer = setTimeout(() => void attempt(delay * 4), delay)
        job.timer.unref?.()
        return
      }
      abandon?.()
      warnLog('Accepted settings still not saved after retries', { error: String(error) })
    }
    if (pending.get(key) === job) pending.delete(key)
  }
  await attempt(1000)
}
