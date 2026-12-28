// Stop and Escape for a message between Bridge's queue and its turn. There is no turn
// to end yet, and what the CLI makes of Ctrl+C then depends on the moment: it empties
// its composer, gives the text back or answers that it did not take it. The message
// ends one way here: it goes back to its sender, or its turn is ended as it begins.
import { unread } from './cli-submission-outcomes'
import type { SubmissionQueue } from './cli-submission-queue'
import { final, type Submission } from './cli-submission-state'
import { takeNotes } from './returned-note'

export class SubmissionStop {
  /** Stopped, and the CLI may still begin their turns. */
  private readonly wanted = new Set<string>()
  /** The running turn, and the message it belongs to. */
  private running: { turnId?: string; submissionId?: string } = {}

  constructor(
    private readonly queue: SubmissionQueue,
    private readonly abort: () => boolean,
  ) {
    queue.mod.onNote = (text, again) => takeNotes(queue.session, text, again)
    queue.mod.onTyped = (id, text) => {
      const item = queue.items.get(id)
      if (item) item.text = text
    }
    queue.mod.onReturned = (id) => {
      const item = queue.items.get(id)
      this.wanted.delete(id)
      if (item) unread(queue, item)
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
    const back = () => unread(queue, item)
    if (item.acceptedAt === undefined && queue.mod.withdrawSubmission(item.id)) {
      back()
      return true
    }
    this.wanted.add(item.id)
    return queue.mod.stop!(item.id, back, () => this.end(this.running.submissionId))
  }

  /** The module names the message whose turn begins: that of a stopped one ends, any other goes on. */
  turn(turnId: string | null, submissionId?: string): void {
    if (turnId === null) this.running = {}
    else if (submissionId || turnId !== this.running.turnId) this.running = { turnId, submissionId }
    this.end(submissionId)
  }

  private end(submissionId?: string): void {
    if (submissionId && this.wanted.delete(submissionId)) this.abort()
  }
}
