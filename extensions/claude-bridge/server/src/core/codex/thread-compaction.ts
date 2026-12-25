import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.codex.thread-compaction')
const START_LIMIT_MS = 120_000

interface TurnNote {
  turnId?: string
  item?: { type?: string }
  turn?: { id?: string; status?: string; error?: { message?: string } }
}

/** A compaction the person asked for. codex answers the request at once, and the
 *  compaction is a turn of its own: its record and the end of that turn are the
 *  receipt. */
export class ThreadCompaction {
  private asked?: { turnId?: string; recorded: boolean; finish(error?: Error): void }

  /** Ends the wait; without an error the compaction is done. */
  finish(error?: Error): void {
    this.asked?.finish(error)
  }

  /** Reads one notification of the thread. Returns the turn of the compaction
   *  the person asked for, also with the notification that ends it. */
  observe(method: string, params: unknown, isOver: (turnId: string) => boolean): string | undefined {
    const { asked } = this
    if (!asked) return undefined
    const { turnId, item, turn } = (params ?? {}) as TurnNote
    if (method === 'turn/started' && turn?.id && !isOver(turn.id)) asked.turnId ??= turn.id
    if (method === 'item/completed' && turnId && !isOver(turnId) && item?.type === 'contextCompaction') {
      asked.turnId ??= turnId
      if (turnId === asked.turnId) asked.recorded = true
    }
    if (method === 'turn/completed' && turn?.id && turn.id === asked.turnId) {
      const completed = turn.status === 'completed'
      const why = turn.error?.message ?? (completed ? undefined : turn.status) ?? 'missing completion receipt'
      asked.finish(completed && asked.recorded ? undefined : new Error(`codex compaction failed: ${why}`))
    }
    return asked.turnId
  }

  /** Sends the request and waits for the receipt. */
  async run(request: () => Promise<unknown>): Promise<void> {
    let finish!: (error?: Error) => void
    const receipt = new Promise<void>((resolve, reject) => {
      finish = (error) => {
        clearTimeout(timer)
        if (this.asked?.finish === finish) this.asked = undefined
        if (error) reject(error)
        else resolve()
      }
      // A long chat takes minutes: the turn's own end is waited for, only its start has a limit.
      const timer = setTimeout(
        () => this.asked?.turnId || finish(new Error('codex did not start the compaction')),
        START_LIMIT_MS,
      )
      timer.unref?.()
    })
    // A failed turn can precede the RPC acknowledgement.
    void receipt.catch(() => undefined)
    this.asked = { recorded: false, finish }
    try {
      await Promise.all([request(), receipt])
    } finally {
      finish(new Error('codex compaction did not complete'))
    }
  }
}
