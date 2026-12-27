import { final, type Submission } from './cli-submission-state'
import type { SubmissionHolds } from './cli-submission-holds'
import type { SubmissionQueue } from './cli-submission-queue'
import { onInputActivity } from './input-activity'
import { launchPhaseOf, type LaunchPhase } from './launch-phase'
import { registeredTimers } from '../utils/registered-timers'

const { setTimeout, clearTimeout } = registeredTimers('cli-submissions.deadline')

/** An accepted idle submit whose prompt row has not appeared this long after
 * the CLI went idle again, in a transcript read since then, is reported
 * unconfirmed instead of blocking the queue. Time alone proves nothing: a
 * loaded host can read the row later than any fixed delay. */
export const UNMATCHED_MS = 5000
/** A prompt that stays away this long gets the driver's reason in the chat. */
export const PROMPT_NOTICE_MS = 1500
/** A turn status this long past the prompt's return is reported stuck. */
export const STUCK_TURN_MS = 30_000

/** A CLI that has not answered for this long is shown in the chat (cli-mod-link.ts);
 *  a shorter silence is over before it matters. */
export const LINK_NOTICE_MS = 10_000

/** Earliest state deadline; input readiness is signalled by its owner. */
export function submissionDeadline(
  now: number,
  sent: Submission | undefined,
  busy: boolean,
  handOffAt: number,
  progressAt: number,
  items: Iterable<Submission>,
  promptWaitSince?: number,
  promptBackSince?: number,
  launch?: LaunchPhase,
): number {
  let next = Infinity
  const consider = (at?: number) => {
    if (at !== undefined && at > now) next = Math.min(next, at)
  }
  if (launch?.phase === 'starting') consider(launch.deadline)
  if (sent && !final(sent) && !busy) {
    if (sent.acceptedAt === undefined && sent.idleSince === undefined)
      consider(Math.max(handOffAt, progressAt) + 30_001)
    else consider(sent.idleSince === undefined ? undefined : sent.idleSince + UNMATCHED_MS + 1)
  }
  for (const item of items) {
    if (item.turnedAwayAt !== undefined && !final(item)) consider(item.turnedAwayAt + UNMATCHED_MS + 1)
    if (item.state === 'queued' && item.transportWaitSince !== undefined) {
      consider(item.transportWaitSince + LINK_NOTICE_MS)
      consider(item.transportWaitSince + 30_000)
    }
  }
  consider(promptWaitSince === undefined ? undefined : promptWaitSince + PROMPT_NOTICE_MS)
  consider(promptBackSince === undefined ? undefined : promptBackSince + STUCK_TURN_MS)
  return next
}

/** When a queue looks at its messages again: input activity, and one concrete deadline. */
export class SubmissionAlarm {
  private timer: ReturnType<typeof setTimeout> | undefined
  private offActivity?: () => void
  private readonly activity = () => this.queue.changed()

  constructor(
    private queue: SubmissionQueue,
    private holds: SubmissionHolds,
  ) {}

  /** One concrete deadline. Readiness itself arrives through input activity. */
  set(): void {
    this.disarm()
    const { queue, holds } = this
    if (queue.retired || !queue.capable || !queue.pending()) {
      this.offActivity?.()
      this.offActivity = undefined
      return
    }
    this.offActivity ??= onInputActivity(queue.session, this.activity)
    const now = Date.now()
    const sent = queue.onWay()[0]
    const next = submissionDeadline(
      now,
      sent,
      queue.busy(),
      queue.handOffAt,
      sent ? (queue.mod.progressAt?.(sent.id) ?? 0) : 0,
      queue.items.values(),
      holds.promptWaitSince,
      holds.promptBackSince,
      launchPhaseOf(queue.session),
    )
    if (next === Infinity) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      queue.changed()
    }, next - now)
    this.timer.unref()
  }

  off(): void {
    this.disarm()
    this.offActivity?.()
  }

  private disarm(): void {
    clearTimeout(this.timer)
    this.timer = undefined
  }
}
