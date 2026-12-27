// Stop and Escape for a message between Bridge's queue and its turn. There is no turn
// to end yet, and what the CLI makes of Ctrl+C then depends on the moment: it empties
// its composer, gives the text back or answers that it did not take it. The message
// ends one way here: it goes back to its sender, or its turn is ended as it begins.
import { dropped } from './cli-submission-outcomes'
import type { SubmissionQueue } from './cli-submission-queue'
import { final, type Submission } from './cli-submission-state'

export class SubmissionStop {
  /** Stopped, and the CLI may still begin its turn. */
  private wanted?: Submission

  constructor(
    private readonly queue: SubmissionQueue,
    private readonly abort: () => boolean,
  ) {
    queue.mod.onReturned = (id) => {
      const item = queue.items.get(id)
      if (item) dropped(queue, item)
    }
  }

  /** The messages on their way are stopped. False: none is, or the terminal's key has to stop one. */
  request(): boolean {
    if (!this.queue.mod.stop) return false
    const going = this.queue.onWay().filter((item) => item.state === 'sending' && !item.cutIn && !final(item))
    return going.length > 0 && going.map((item) => this.stop(item)).every(Boolean)
  }

  get going(): boolean {
    return !!this.queue.mod.stop && this.queue.onWay().some((item) => item.state === 'sending' && !item.cutIn)
  }

  private stop(item: Submission): boolean {
    const { queue } = this
    const back = () => dropped(queue, item)
    if (item.acceptedAt === undefined && queue.mod.withdrawSubmission(item.id)) {
      back()
      return true
    }
    this.wanted = item
    const taken = queue.mod.stop!(item.id, back, () => {
      if (queue.busy()) this.turnStarted()
      else if (final(item)) this.wanted = undefined
    })
    return taken
  }

  /** Its turn begins after all. */
  turnStarted(): void {
    const item = this.wanted
    this.wanted = undefined
    if (item && !item.rejected) this.abort()
  }

  /** The next message goes: a turn that begins now is not the stopped one's. */
  forget(): void {
    this.wanted = undefined
  }
}
