// A CLI start costs about a second of CPU. Twenty chats woken at once would
// all take several seconds; a bounded pool lets the first ones through fast.
// A wake for a message someone already sent goes before a warm-up (the user
// is typing in a sleeping chat), and warm-ups never take the last slot, so a
// burst of them cannot hold up a waiting message. A queued warm-up whose
// message arrives is promoted in place (`ticket.urgent = true`).

import { runtimeCounter } from '../utils/runtime-counters'
export interface WakeTicket {
  urgent: boolean
}

interface Waiter {
  ticket: WakeTicket
  limit: number
  grant: () => void
}

let wakeActive = 0
const wakeQueue: Waiter[] = []

function mayStart(ticket: WakeTicket, limit: number): boolean {
  return wakeActive < (ticket.urgent || limit < 2 ? limit : limit - 1)
}

function grantNext(): void {
  for (;;) {
    let index = wakeQueue.findIndex((w) => w.ticket.urgent && mayStart(w.ticket, w.limit))
    if (index < 0) index = wakeQueue.findIndex((w) => mayStart(w.ticket, w.limit))
    if (index < 0) return
    wakeQueue.splice(index, 1)[0]!.grant()
  }
}

export function acquireWakeSlot(
  limit: number,
  ticket: WakeTicket = { urgent: true },
  signal?: AbortSignal,
): Promise<() => void> {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const abort = () => {
      const index = wakeQueue.indexOf(waiter)
      if (index < 0) return
      wakeQueue.splice(index, 1)
      signal?.removeEventListener('abort', abort)
      reject(signal?.reason ?? new Error('Wake cancelled'))
      grantNext()
    }
    const grant = () => {
      signal?.removeEventListener('abort', abort)
      wakeActive++
      let released = false
      resolve(() => {
        if (released) return
        released = true
        wakeActive--
        grantNext()
      })
    }
    const waiter = { ticket, limit, grant }
    wakeQueue.push(waiter)
    signal?.addEventListener('abort', abort, { once: true })
    grantNext()
  })
}

/** A queued warm-up became urgent: let it through if a slot is free. */
export function promoteWake(ticket: WakeTicket): void {
  if (ticket.urgent) return
  ticket.urgent = true
  grantNext()
}

/** Test hook: the pool's current occupancy. */
export function wakePoolState(): { active: number; queued: number } {
  return { active: wakeActive, queued: wakeQueue.length }
}

runtimeCounter('sessions.wakeActive', () => wakeActive)
runtimeCounter('sessions.wakeQueued', () => wakeQueue.length)
