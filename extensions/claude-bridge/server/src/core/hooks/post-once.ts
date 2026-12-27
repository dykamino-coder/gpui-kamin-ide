import type { RegisteredHook } from './types'
import { sessionOnce } from './session-once'
import { listSession } from './registry'
import { callKey } from './call-key'

const held = new WeakMap<RegisteredHook, { id: string; key: string; until: number }>()
const spent = new WeakSet<RegisteredHook>()
const running = new WeakSet<RegisteredHook>()

export function postTaken(hook: RegisteredHook): boolean {
  return spent.has(hook) || running.has(hook) || (held.get(hook)?.until ?? 0) > Date.now()
}

// A retry of the same request carries the same offer. Identical arguments
// on a different request must not acquire or release this reservation.
export function offerPost(hook: RegisteredHook, id: string, tool: string, input: unknown): boolean {
  if (!sessionOnce(hook)) return true
  if (postTaken(hook)) return held.get(hook)?.id === id
  held.set(hook, { id, key: callKey(tool, input), until: Date.now() + 15 * 60 * 1000 })
  return true
}

export function settlePosts(sessionId: string, id: string | undefined, key: string, runs: { hookId: string }[]) {
  for (const hook of listSession(sessionId)) {
    const hold = held.get(hook)
    if (!hold || (id !== undefined ? hold.id !== id : hold.key !== key)) continue
    held.delete(hook)
    if (runs.some((run) => run.hookId === hook.id)) spent.add(hook)
  }
}

export function startPost(hook: RegisteredHook) {
  running.add(hook)
  return (started: boolean) => {
    running.delete(hook)
    if (started) spent.add(hook)
  }
}
