// Every chat is served by the same thread. Work that goes through a whole
// transcript runs in turns: one job for a few milliseconds, then the server
// answers whatever has come in, then the next job. Five chats opening at once
// take five turns, never one five times as long. An index that nobody waits for
// takes a turn only when no other job wants it.
import { setImmediate } from 'node:timers'
import { runtimeCounter } from './runtime-counters'

/** Long work of all jobs together before the server is let go on. */
export const TURN_MS = 8
/** A job this short never waits: a live chat's next lines among them. */
const SHORT_MS = 2

let turnStarted = -Infinity
let scheduled = false
const waiting: Array<() => void> = []
const background: Array<() => void> = []
const jobs = () => waiting.length + background.length
runtimeCounter('longWorkWaiting', jobs)

function schedule(): void {
  if (scheduled || !jobs()) return
  scheduled = true
  setImmediate(() => {
    scheduled = false
    turnStarted = performance.now()
    ;(waiting.shift() ?? background.shift())!()
    schedule()
  })
}

/** One job. Ask between two pieces of work: `if (work.over()) await work.pause()`. */
export class LongWork {
  private readonly started = performance.now()

  /** `idle`: nobody waits for the result. */
  constructor(private readonly idle = false) {}

  over(): boolean {
    const now = performance.now()
    return now - this.started >= SHORT_MS && now - turnStarted >= TURN_MS
  }

  /** Resolves when this job has the next turn. */
  pause(): Promise<void> {
    return new Promise((resolve) => {
      ;(this.idle ? background : waiting).push(resolve)
      schedule()
    })
  }
}
