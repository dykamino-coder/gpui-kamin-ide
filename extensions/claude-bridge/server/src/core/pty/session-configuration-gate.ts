import type { PtySession } from '../types/pty'

type Gate = { generation: symbol; waiting: Map<unknown, () => void> }
const gates = new WeakMap<PtySession, Gate>()

export const configurationPending = (session: PtySession): boolean => gates.has(session)

/** Reattachment never stops a turn already running. Only its successors wait
 * for the newly attached host's configuration, including previously queued input. */
export function beginConfiguration(session: PtySession): () => void {
  const gate = gates.get(session) ?? { generation: Symbol(), waiting: new Map() }
  const generation = (gate.generation = Symbol())
  gates.set(session, gate)
  return () => {
    if (gate.generation !== generation) return
    gates.delete(session)
    const waiting = [...gate.waiting.values()]
    gate.waiting.clear()
    for (const resume of waiting) resume()
  }
}

export function deferUntilConfigured(session: PtySession, key: unknown, resume: () => void): boolean {
  const gate = gates.get(session)
  if (!gate) return false
  gate.waiting.set(key, resume)
  return true
}
