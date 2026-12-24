// Idle policies wake for state changes or an actual expiry, never for a sweep.
import { eventBus, type BridgeEvent } from '../events/bus'
import { warnLog } from '../logging'
import type { PtySession } from '../types/pty'
import { registeredTimers } from '../utils/registered-timers'
import { runtimeCounter } from '../utils/runtime-counters'
import { onCommandsChanged } from './commands-change'
import { sessions } from './session-core'

const listeners = new Map<string, Set<() => void>>()
let unsubscribe: (() => void)[] = []
runtimeCounter('sessionPolicySessions', () => listeners.size)
runtimeCounter('sessionPolicyObservers', () => [...listeners.values()].reduce((sum, members) => sum + members.size, 0))
runtimeCounter('sessionPolicySharedListeners', () => unsubscribe.length)

export function sessionPolicyChanged(sessionId: string): void {
  const members = listeners.get(sessionId)
  if (members) for (const listener of members) listener()
}

/** A turn began or ended, the CLI reported in, or the last waiting message left
 *  Bridge. Idle time counts from here: counted from the message being sent, a
 *  long turn or a long wait left the chat overdue, and it was stopped the
 *  moment that work ended. */
export function sessionWasUsed(session: Pick<PtySession, 'id' | 'lastActivityAt'>): void {
  session.lastActivityAt = new Date()
  sessionPolicyChanged(session.id)
}

function changed(event: BridgeEvent): void {
  const data = event.data as { sessionId?: string; parentSessionId?: string }
  if (data?.sessionId) sessionPolicyChanged(data.sessionId)
  if (data?.parentSessionId) sessionPolicyChanged(data.parentSessionId)
}

function observe(sessionId: string, listener: () => void): () => void {
  if (!listeners.size) {
    unsubscribe = [
      ...(['session:updated', 'session:destroyed', 'elicitation:resolved'] as const).map((type) =>
        eventBus.on(type, changed),
      ),
      onCommandsChanged(sessionPolicyChanged),
    ]
  }
  let members = listeners.get(sessionId)
  if (!members) listeners.set(sessionId, (members = new Set()))
  members.add(listener)
  return () => {
    members.delete(listener)
    if (!members.size) listeners.delete(sessionId)
    if (!listeners.size) {
      for (const close of unsubscribe) close()
      unsubscribe = []
    }
  }
}

/** check returns the next real deadline, or nothing while blocked/finished.
 *  Changes coalesce into one check and can advance or postpone an expiry.
 *  Blocker release wakes a dormant check without touching other sessions. */
export function sessionDeadline(
  sessionId: string,
  kind: string,
  check: (now: number) => number | undefined,
): () => void {
  const { setTimeout, clearTimeout } = registeredTimers(kind)
  let timer: ReturnType<typeof setTimeout> | undefined
  let closed = false
  let scheduled = false
  const run = () => {
    timer = undefined
    scheduled = false
    if (closed) return
    try {
      const due = check(Date.now())
      if (due !== undefined && !closed) arm(Math.max(1, due - Date.now()))
    } catch (error) {
      warnLog('Session idle policy failed', { sessionId, kind, error: String(error) })
    }
  }
  const arm = (delay: number) => {
    timer = setTimeout(run, delay)
    timer.unref?.()
  }
  const closeObserver = observe(sessionId, () => {
    if (closed || scheduled) return
    if (timer) clearTimeout(timer)
    scheduled = true
    arm(0)
  })
  arm(0)
  return () => {
    closed = true
    if (timer) clearTimeout(timer)
    timer = undefined
    closeObserver()
  }
}

/** Lifecycle attachment is O(1) per created/destroyed session. The only full
 *  walk is startup, to include sessions that already existed. */
export function followSessionPolicies(attach: (session: PtySession) => () => void): () => void {
  const owned = new Map<string, { session: PtySession; close: () => void }>()
  const add = (session: PtySession) => {
    const previous = owned.get(session.id)
    if (previous?.session === session) return
    previous?.close()
    owned.set(session.id, { session, close: attach(session) })
  }
  const created = eventBus.on('session:created', (event) => {
    const session = sessions.get((event.data as { sessionId: string }).sessionId)
    if (session) add(session)
  })
  const destroyed = eventBus.on('session:destroyed', (event) => {
    const id = (event.data as { sessionId: string }).sessionId
    owned.get(id)?.close()
    owned.delete(id)
  })
  for (const session of sessions.values()) add(session)
  return () => {
    created()
    destroyed()
    for (const entry of owned.values()) entry.close()
    owned.clear()
  }
}

/** A socket can replace its session; refresh transfers its deadline atomically. */
export function boundSessionDeadline(
  current: () => string | null,
  kind: string,
  check: (session: PtySession, now: number) => number | undefined,
) {
  let bound: PtySession | undefined
  let stop: (() => void) | undefined
  let closed = false
  const refresh = () => {
    if (closed) return
    const id = current()
    const next = id ? sessions.get(id) : undefined
    if (next === bound) {
      if (id) sessionPolicyChanged(id)
      return
    }
    stop?.()
    stop = undefined
    bound = next
    if (next)
      stop = sessionDeadline(next.id, kind, (now) => {
        if (current() !== next.id || sessions.get(next.id) !== next) return
        return check(next, now)
      })
  }
  refresh()
  return Object.assign(
    () => {
      if (closed) return
      closed = true
      stop?.()
      bound = undefined
    },
    { refresh },
  )
}
