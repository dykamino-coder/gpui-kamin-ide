/** A random id for a submission (crypto.randomUUID where the runtime has it:
 *  every Node, every browser page in a secure context). */
export function newId(): string {
  const crypto = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
  if (crypto?.randomUUID) return crypto.randomUUID()
  return `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export type Unsubscribe = () => void

export function subscribe<T>(set: Set<T>, listener: T): Unsubscribe {
  set.add(listener)
  return () => {
    set.delete(listener)
  }
}

/** Wait until `accept` takes a state; reject when it turns `hopeless` or after `timeoutMs`. */
export function untilState<S, T>(wait: {
  current(): S
  subscribe(listener: (state: S) => void): Unsubscribe
  timeoutMs: number
  what: string
  accept(state: S): T | undefined
  hopeless(state: S): boolean
  reason(state: S): string | undefined
}): Promise<T> {
  return new Promise((resolve, reject) => {
    const check = (state: S): boolean => {
      const value = wait.accept(state)
      if (value !== undefined) resolve(value)
      else if (wait.hopeless(state)) reject(new Error(wait.reason(state) ?? `The ${wait.what} closed`))
      else return false
      return true
    }
    if (check(wait.current())) return
    const timer = setTimeout(() => {
      off()
      reject(new Error(`No ${wait.what} within ${wait.timeoutMs} ms`))
    }, wait.timeoutMs)
    const off = wait.subscribe((state) => {
      if (!check(state)) return
      clearTimeout(timer)
      off()
    })
  })
}

/** Listeners of one kind of event; each emit reaches those present when it
 *  began. A listener that throws is reported to `fault` and the others still
 *  run: a consumer's bug never interrupts the session's own work. */
export class Channel<T> {
  private readonly listeners = new Set<(value: T) => void>()
  constructor(private readonly fault: (error: unknown) => void = reportListenerError) {}
  get size(): number {
    return this.listeners.size
  }
  on(listener: (value: T) => void): Unsubscribe {
    return subscribe(this.listeners, listener)
  }
  emit(value: T): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(value)
      } catch (error) {
        this.fault(error)
      }
    }
  }
}

export function reportListenerError(error: unknown): void {
  console.error(`[Bridge] a session listener failed: ${describe(error)}`)
}

const FINAL = new Set(['read', 'cancelled', 'fallback'])

/** The final receipt of `id` (read, cancelled, fallback or a refusal). */
export function untilFinal<R extends { id: string; state?: string; rejected?: unknown }>(
  rows: Channel<R>,
  id: string,
  timeoutMs: number,
): Promise<R> {
  const final = (row?: R) => row?.id === id && (FINAL.has(row.state ?? '') || !!row.rejected)
  return untilState<R | undefined, R>({
    current: () => undefined,
    subscribe: (listener) => rows.on(listener),
    timeoutMs,
    what: `final receipt for ${id}`,
    accept: (row) => (final(row) ? row : undefined),
    hopeless: () => false,
    reason: () => undefined,
  })
}

/** A transport error for people: its message, never its object. */
export function describe(error: unknown): string {
  if (error instanceof Error) return error.message
  const message = (error as { message?: unknown } | null)?.message
  return typeof message === 'string' ? message : 'Connection error'
}
