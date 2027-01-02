import type { PtySession } from '../types/pty'
import { publishSubmission } from './submission-receipts'
import { errorText } from '@kamin/bridge-contracts/error-text'

/** Ownership lasts until synchronous transfer to the engine's queue. A continuation
 * captures the entry itself: a new queue cannot revive a cancelled operation. */
const queues = new WeakMap<PtySession, Map<string | symbol, Preparation>>()
export const deliveryGates = new WeakMap<PtySession, Promise<void>>()

export class Preparation {
  private readonly engine: PtySession['engine']
  /** What the person asked of the message meanwhile: its queue does not know it yet. */
  asked?: () => void
  constructor(
    readonly session: PtySession,
    readonly text: string,
    readonly id: string | undefined,
    private readonly key: string | symbol,
    private readonly items: Map<string | symbol, Preparation>,
    private readonly start: (entry: Preparation) => void,
  ) {
    this.engine = session.engine
  }

  owns(): boolean {
    return this.items.get(this.key) === this
  }

  run(): void {
    if (!this.owns()) return
    const gate = deliveryGates.get(this.session)
    if (gate) {
      void gate.then(
        () => this.run(),
        (error) => {
          if (this.owns()) returnPreparing(this.session, error)
        },
      )
      return
    }
    try {
      this.start(this)
    } catch (error) {
      this.fail(error)
    }
  }

  finish(action: () => void): void {
    if (!this.owns()) return
    const head = this.items.values().next().value === this
    this.items.delete(this.key)
    const next = head ? this.items.values().next().value : undefined
    try {
      if (this.engine !== this.session.engine) this.reject('Engine changed while checking the command. Please retry.')
      else {
        action()
        this.asked?.()
      }
    } catch (error) {
      this.reject(error)
    } finally {
      next?.run()
    }
  }

  fail(error: unknown, takenBack = false): void {
    this.asked = undefined
    this.finish(() => this.reject(error, takenBack))
  }

  reject(error: unknown, takenBack = false): void {
    if (!this.id) return
    publishSubmission(this.session, {
      id: this.id,
      text: this.text,
      state: 'cancelled',
      rejected: true,
      ...(takenBack ? { takenBack: true } : {}),
      cancelable: false,
      createdAt: Date.now(),
      warning: errorText(error),
    })
  }
}

export function cancelPreparation(session: PtySession, id: string): boolean {
  const entry = queues.get(session)?.get(id)
  if (!entry) return false
  entry.fail('Not sent: returned to the composer.', true)
  return true
}

/** The last request about a message goes to the engine's queue together with the message. */
export function askAfterPreparation(session: PtySession, id: string, request: () => void): boolean {
  const entry = queues.get(session)?.get(id)
  if (entry) entry.asked = request
  return !!entry
}

export function preparing(session: PtySession, id: string): boolean {
  return queues.get(session)?.has(id) ?? false
}

export function prepareInOrder(
  session: PtySession,
  text: string,
  id: string | undefined,
  start: (entry: Preparation) => void,
) {
  let items = queues.get(session)
  if (!items) queues.set(session, (items = new Map()))
  const key = id || Symbol()
  if (items.has(key)) return
  const entry = new Preparation(session, text, id, key, items, start)
  items.set(key, entry)
  if (items.size === 1) entry.run()
}

export function returnPreparing(
  session: PtySession,
  /** Undefined: the person took them back with Escape. */
  error: unknown,
  scope: 'identified' | 'all' = 'all',
): string[] {
  const items = queues.get(session)
  if (!items?.size) return []
  const head = items.values().next().value
  const rows: Preparation[] = []
  for (const [key, row] of items) {
    // Escape cannot return an anonymous send to its composer, so it keeps its place and runs once.
    if (scope === 'identified' && !row.id) continue
    items.delete(key)
    rows.push(row)
  }
  const next = items.values().next().value
  for (const row of rows) row.reject(error ?? 'Not sent: returned to the composer by Escape.', error === undefined)
  if (next !== head) next?.run()
  return rows.flatMap(({ id }) => (id ? [id] : []))
}
