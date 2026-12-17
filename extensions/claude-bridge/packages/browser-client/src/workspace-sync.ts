import { deferred } from './deferred'
import type { BridgeSocket, HostPort } from './socket'
import type { WorkspaceSnapshot } from './client'

type Request = ReturnType<typeof deferred<WorkspaceSnapshot>> & {
  id: number
  timer: ReturnType<typeof setTimeout>
  snapshot?: WorkspaceSnapshot
}

// The host echoes the request ID on every event of a snapshot.
// Share requests only until start. A caller joining mid-replay needs its own
// complete transcript, so it can reserve the next snapshot.
export function workspaceSync(send: (syncId: number) => void, timeoutMs: number) {
  let serial = 0
  let expiredStarts = 0
  let skipping = false
  let waiting: Request | undefined
  let receiving: Request | undefined

  function remove(request: Request) {
    clearTimeout(request.timer)
    if (waiting === request) waiting = undefined
    if (receiving === request) receiving = undefined
  }

  function fail(request: Request, error: unknown) {
    remove(request)
    request.reject(error)
  }

  function request() {
    const timer = setTimeout(() => {
      if (waiting === next) expiredStarts++
      fail(next, new Error('Workspace snapshot timed out'))
    }, timeoutMs)
    const next = { ...deferred<WorkspaceSnapshot>(), id: ++serial, timer }
    waiting = next
    try { send(next.id) } catch (error) { fail(next, error) }
    return next
  }

  // Filter before the transport fans events out to cache and UI listeners.
  // Invokes and unrelated messages do not belong to the replay.
  function accept(frame: unknown) {
    const event = frame as { kind?: string; channel?: string; syncId?: unknown }
    if (event.kind !== 'event') return true
    const start = event.channel === 'workspace:snapshot-start'
    if (event.syncId !== undefined) {
      const owner = start ? waiting : receiving
      if (!owner || event.syncId !== owner.id) return false
      if (start) {
        expiredStarts = 0
        skipping = false
      }
      return true
    }
    // Older hosts deliver one ordered bracket per request. Count missing
    // starts without retaining their snapshots, callbacks or request IDs.
    if (start) {
      skipping = expiredStarts > 0
      if (skipping) expiredStarts--
    }
    if (!skipping) return true
    if (event.channel === 'workspace:snapshot-end') skipping = false
    return false
  }

  return {
    port(socket: BridgeSocket): HostPort {
      return {
        ...socket,
        onHostMessage: receive => socket.onHostMessage(frame => {
          if (accept(frame)) receive(frame)
        }),
      }
    },
    refresh() {
      // This replay is automatic. An explicit concurrent sync still receives
      // the shared promise and observes any error.
      if (!waiting && !receiving) void request().promise.catch(() => {})
    },
    sync() {
      return (waiting ?? request()).promise.then(snapshot => structuredClone(snapshot))
    },
    start(snapshot: WorkspaceSnapshot) {
      if (receiving) fail(receiving, new Error('Workspace snapshot interrupted'))
      receiving = waiting
      waiting = undefined
      if (receiving) receiving.snapshot = snapshot
    },
    end() {
      if (!receiving?.snapshot) return
      const current = receiving
      const snapshot = receiving.snapshot
      remove(current)
      current.resolve(snapshot)
    },
    disconnect() {
      expiredStarts = 0
      skipping = false
      if (waiting) fail(waiting, new Error('Workspace disconnected during snapshot'))
      if (receiving) fail(receiving, new Error('Workspace disconnected during snapshot'))
    },
  }
}
