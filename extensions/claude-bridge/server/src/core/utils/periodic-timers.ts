// Every unbounded periodic timer the server keeps per session, socket or
// watcher goes through here. Members of one kind share ONE interval: N idle
// sessions wake the event loop once per period of each kind, not N times, and
// the runtime diagnostics count the live members by kind. periodic-timers.test.ts
// fails on a raw setInterval outside the files it lists as process-wide.
// A shared interval never keeps the process alive; a session's lifetime does.
import { warnLog } from '../logging'
import { registeredTimers } from './registered-timers'

const { clearInterval, setInterval } = registeredTimers('core.utils.periodic-timers')

interface Group {
  timer: ReturnType<typeof setInterval>
  members: Set<() => void>
}

const groups = new Map<string, Group>()

export interface Periodic {
  /** Idempotent: a second clear changes nothing. */
  clear(): void
}

/** Run `run` every `ms` (the first run within one period) until cleared. */
export function periodic(kind: string, ms: number, run: () => void): Periodic {
  const key = `${kind}@${ms}`
  let group = groups.get(key)
  if (!group) {
    const members = new Set<() => void>()
    const timer = setInterval(() => {
      for (const member of [...members]) {
        try {
          member()
        } catch (error) {
          // One member's failure must not stop the others of its kind.
          warnLog('Periodic task failed', { kind, error: String(error) })
        }
      }
    }, ms)
    timer.unref?.()
    groups.set(key, (group = { timer, members }))
  }
  // A distinct function per registration: the same callback may be registered twice.
  const member = () => run()
  group.members.add(member)
  const owner = group
  return {
    clear() {
      if (!owner.members.delete(member) || owner.members.size) return
      clearInterval(owner.timer)
      if (groups.get(key) === owner) groups.delete(key)
    },
  }
}

/** Live periodic members by kind. */
export function periodicCounts(): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const [key, group] of groups) {
    const kind = key.slice(0, key.lastIndexOf('@'))
    counts[kind] = (counts[kind] ?? 0) + group.members.size
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)))
}

/** Shared intervals actually scheduled (wakeups per period, all kinds). */
export function periodicIntervals(): number {
  return groups.size
}
