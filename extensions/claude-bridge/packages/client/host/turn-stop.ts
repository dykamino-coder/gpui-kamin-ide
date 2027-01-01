// The person's Stop of the turn that runs. It belongs to the chat, not to the page
// it was pressed on: every view shows the same of it. Whether it arrived is what
// the server says when the chat is back. Silence says nothing.
import type { TurnStopState } from '../session/session-activity.js'
import { newId } from '../session/util.js'

export class TurnStop {
  /** The presses of which any may have stopped this turn. */
  private ids = new Set<string>()
  private state?: TurnStopState | undefined

  constructor(
    private readonly tell: (state: TurnStopState | null) => void,
    /** What the server last said: the chat works. */
    private readonly working: () => boolean,
  ) {}

  /** The person stops the turn. `send` hands it to an open connection, or says it could not. */
  press(send: (stopId: string) => boolean): void {
    const id = newId()
    const sent = send(id)
    if (!this.working()) return
    // Nobody knows yet of the one before: either may be the one that arrived.
    if (this.state !== 'lost') this.ids.clear()
    this.ids.add(id)
    this.become(sent ? 'asked' : 'lost')
  }

  /** The connection is gone: nobody knows whether the Stop arrived. */
  broke(): void {
    if (this.state) this.become('lost')
  }

  /** The chat is back with the turn. `lastStop`: the last one its server got. */
  back(lastStop: string | null | undefined): void {
    if (this.state && lastStop && this.ids.has(lastStop)) this.become('asked')
  }

  /** Somebody stopped the turn, and it is not known what came of it. */
  get open(): boolean {
    return this.state !== undefined
  }

  /** The server has said whether the chat works. */
  answered(works: boolean): void {
    if (!works) this.forget()
    else if (this.state === 'lost') this.become('missed')
  }

  forget(): void {
    this.ids.clear()
    this.become(undefined)
  }

  private become(state: TurnStopState | undefined): void {
    if (this.state === state) return
    this.state = state
    this.tell(state ?? null)
  }
}