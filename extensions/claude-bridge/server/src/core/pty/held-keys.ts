// Keys typed while something else is being written into the CLI. They wait their
// turn and take room in the session's input budget until then.
import { warnLog } from '../logging'
import type { PtySession } from '../types/pty'
import { inputBudget } from './session-input-budget'

export class HeldKeys {
  private readonly keys: Array<{ data: string; release(): void }> = []

  constructor(private readonly session: PtySession) {}

  get empty(): boolean {
    return this.keys.length === 0
  }

  /** Why the keys could not be held now. */
  refusal(data: string): string | undefined {
    const room = this.reserve(data)
    if (typeof room === 'string') return room
    room.release()
    return undefined
  }

  /** Holds the keys, or returns why it cannot. */
  hold(data: string): string | undefined {
    const room = this.reserve(data)
    if (typeof room === 'string') return room
    this.keys.push({ data, release: room.release })
    return undefined
  }

  /** Writes them in their order. */
  flush(write: (data: string) => void): void {
    try {
      for (const data of this.take()) write(data)
    } catch (error) {
      // Nobody waits for these keys any more, and a timer must not throw.
      warnLog('input: held keys did not reach the CLI', { sessionId: this.session.id, error: String(error) })
    }
  }

  take(): string[] {
    return this.keys.splice(0).map(({ data, release }) => {
      release()
      return data
    })
  }

  private reserve(data: string): { release(): void } | string {
    return inputBudget(this.session).reserve(Buffer.byteLength(data))
  }
}
