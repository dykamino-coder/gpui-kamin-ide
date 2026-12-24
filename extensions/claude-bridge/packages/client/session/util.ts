/** A random id for a submission (crypto.randomUUID where the runtime has it:
 *  every Node, every browser page in a secure context). */
export function newId(): string {
  const crypto = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
  if (crypto?.randomUUID) return crypto.randomUUID()
  return `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/** This client process, named in its command reports (CommandReport.instance). */
export const CLIENT_INSTANCE = newId()

/** Bounded by insertion order. A replacement becomes the newest entry. */
export function keepLatest<T>(map: Map<string, T>, id: string, value: T, limit: number): void {
  map.delete(id)
  map.set(id, value)
  if (map.size > limit) map.delete(map.keys().next().value!)
}

export type Unsubscribe = () => void

export function subscribe<T>(set: Set<T>, listener: T): Unsubscribe {
  set.add(listener)
  return () => {
    set.delete(listener)
  }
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

/** A transport error for people: its message, never its object. */
export function describe(error: unknown): string {
  if (error instanceof Error) return error.message
  const message = (error as { message?: unknown } | null)?.message
  return typeof message === 'string' ? message : 'Connection error'
}
