// One budget for everything a session's input holds inside Bridge before it
// reaches the CLI: messages waiting for a prompt, a queue, a wake or an engine
// switch, and keys typed while a message is being pasted. Input is accepted only after it has
// reserved its place; beyond the budget the sender gets the reason back.
import type { PtySession } from '../types/pty'
import { sessionPolicyChanged } from './session-policy'

export const INPUT_BUDGET = { messages: 64, bytes: 4 * 1024 * 1024 }

const mib = (bytes: number) => `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MiB`

export class SessionInputBudget {
  private messages = new Map<string, number>()
  private bytes = 0

  /** `emptied`: the last held message left. */
  constructor(
    private readonly limits = INPUT_BUDGET,
    private readonly emptied?: () => void,
  ) {}

  /** A message is still on its way to the CLI. */
  holdsMessage(): boolean {
    return this.messages.size > 0
  }

  /** Reserves a message's place once per id. Returns the refusal reason when
   *  there is none; a repeated id is already counted. */
  hold(id: string, text: string): string | undefined {
    if (this.messages.has(id)) return undefined
    const size = Buffer.byteLength(text)
    if (this.messages.size >= this.limits.messages)
      return `Not sent: ${this.messages.size} messages already wait to reach the CLI. Your text is back in the input; send it again once some are delivered.`
    const over = this.room(size)
    if (over) return over
    this.messages.set(id, size)
    this.bytes += size
    return undefined
  }

  /** The message left Bridge (reached the CLI) or was refused. */
  settle(id: string): void {
    const size = this.messages.get(id)
    if (size === undefined) return
    this.messages.delete(id)
    this.bytes -= size
    if (!this.messages.size) this.emptied?.()
  }

  /** Bytes without an id (typed keys); the returned release frees them once. */
  reserve(size: number): { release(): void } | string {
    const over = this.room(size)
    if (over) return over
    this.bytes += size
    let released = false
    return {
      release: () => {
        if (released) return
        released = true
        this.bytes -= size
      },
    }
  }

  private room(size: number): string | undefined {
    if (this.bytes + size <= this.limits.bytes) return undefined
    return `Not sent: input waiting for the CLI would exceed ${mib(this.limits.bytes)}. Your text is back in the input; send it again once the CLI has taken what waits.`
  }
}

const budgets = new WeakMap<object, SessionInputBudget>()

/** The budget of a session, or of a sleeping chat whose input waits for its wake. */
export function inputBudget(owner: PtySession | object): SessionInputBudget {
  let budget = budgets.get(owner)
  if (!budget) {
    // Idle policies wait while a message is held; nothing else may follow it.
    const emptied = 'id' in owner ? () => sessionPolicyChanged(owner.id) : undefined
    budgets.set(owner, (budget = new SessionInputBudget(INPUT_BUDGET, emptied)))
  }
  return budget
}

/** A receipt that ends Bridge's hold on a message. */
export function releasesInput(receipt: { rejected?: boolean; committed?: boolean; state?: string }): boolean {
  return !!receipt.rejected || !!receipt.committed || !['queued', 'sending'].includes(String(receipt.state))
}
