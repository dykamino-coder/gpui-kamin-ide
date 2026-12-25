import type { PtySession } from '../types/pty'
import { configurationPending, deferUntilConfigured } from './session-configuration-gate'
import { inputBudget } from './session-input-budget'

type HeldKey = { data: string; release(): void }
const held = new WeakMap<PtySession, HeldKey[]>()

export function clearConfiguredInput(session: PtySession): void {
  for (const key of held.get(session)?.splice(0) ?? []) key.release()
  held.delete(session)
}

/** Raw terminal input can start a turn too. Native dialog answers and Ctrl+C
 * stay available while successors wait for configuration. */
export function holdConfiguredInput(
  session: PtySession,
  data: string,
  panel: boolean,
  write?: (data: string) => void,
): { refusal?: string } | undefined {
  if (data.includes('\x03')) {
    if (write) clearConfiguredInput(session)
    return
  }
  if (panel || !configurationPending(session)) return
  const reserved = inputBudget(session).reserve(Buffer.byteLength(data))
  if (typeof reserved === 'string') return { refusal: reserved }
  if (!write) {
    reserved.release()
    return {}
  }
  let queue = held.get(session)
  if (!queue) held.set(session, (queue = []))
  queue.push({ data, release: reserved.release })
  const pending = queue
  deferUntilConfigured(session, pending, () => {
    if (held.get(session) === pending) held.delete(session)
    for (const key of pending.splice(0)) {
      key.release()
      write(key.data)
    }
  })
  return {}
}
