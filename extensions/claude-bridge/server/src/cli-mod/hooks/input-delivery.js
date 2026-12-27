// A transport lease is not evidence that the CLI composer accepts input.
// Every dialog remains user-owned. Informational chat commands never reach here.
import {
  armed,
  createReturned,
  expected,
  neverSent,
  noteDelivered,
  promptAnswered,
  returning,
  stopDelivered,
  withoutDelivered,
} from './returned-text.js'

export function createInputDelivery() {
  return { jobs: new Map(), completed: new Map(), inFlight: new Set(), running: false, returned: createReturned() }
}

export function enqueueInput(delivery, command, state) {
  if (delivery.completed.has(command.id)) {
    // The server may have lost the poll response or this receipt. Repeat the
    // receipt, never prompt.submit, when the same process recovers its lease.
    if (state) state.acks.push(delivery.completed.get(command.id))
  } else if (!delivery.jobs.has(command.id) && !delivery.inFlight.has(command.id))
    delivery.jobs.set(command.id, { command, phase: 'ready', since: undefined })
}

/** After Ctrl+C or Escape the CLI takes no plugin prompt until the terminal gets
 * input, and says so in `drop` (CLI_MOD_VERSION): nothing reached the session. */
const STOPPED = /session was stopped and nobody has sent input since/
/** The CLI's word that a stopped prompt starts no turn, now or later: met while its hooks
 * ran, or taken out of the queue of the turn that was stopped. It stores no record of it. */
const UNTAKEN =
  /^the (?:turn was interrupted while the prompt was checked|prompt was removed from the queue before it ran)$/

/** @param {string} [drop] why the CLI did not take the prompt */
function finish(delivery, state, id, rejected = false, drop = '') {
  const ack = {
    id,
    ...(rejected ? { rejected: true } : {}),
    ...(STOPPED.test(drop) ? { stopped: true } : {}),
    ...(UNTAKEN.test(drop) ? { untaken: true } : {}),
  }
  delivery.inFlight.delete(id)
  delivery.completed.set(id, ack)
  if (delivery.completed.size > 512) delivery.completed.delete(delivery.completed.keys().next().value)
  state.acks.push(ack)
}

/** The person stopped a message whose Enter was pressed: it is dropped before its turn, or the
 * server hears that it is too late. */
export function stopInput(delivery, { id, submissionId }, state) {
  const done = delivery.completed.get(id)
  if (done) state.acks.push(done)
  else stopDelivered(delivery.returned, submissionId, (dropped) => finish(delivery, state, id, !dropped))
}

/** `prompt.submit` answers only after the prompt's hooks have run. No turn exists
 * until then, so nothing else tells the server that this CLI is at work on it. */
async function reportSubmitted($, delivery, state) {
  if (!delivery.inFlight.size || state.turnId !== null) return
  const now = await $.clock.now()
  if (now - (delivery.reportedAt ?? -Infinity) < 1000) return
  delivery.reportedAt = now
  for (const id of delivery.inFlight) state.inputEvents.push({ id, state: 'submitted' })
}

/** Takes the texts Bridge delivered out of the composer, and answers what is left there:
 * the person's own. @param {number} [now] only the texts the CLI may be giving back now */
async function ownDraft($, delivery, state, now) {
  // The answer of `prompt.fill` leaves the draft out for a module that never reads it.
  const { text } = await $.prompt.read()
  const rest = withoutDelivered(delivery.returned, text, now)
  if (rest !== text) await $.prompt.fill({ text: rest, mode: 'replace' })
  for (const returned of delivery.returned.back.splice(0)) state.acks.push({ returned })
  return rest
}

function waits(delivery, state, id, job, reason, now) {
  if (job.waitingAt !== undefined && now - job.waitingAt < 1000) return
  state.inputEvents.push({ id, state: 'waiting', reason, sequence: delivery.sequence })
  job.waitingAt = now
}

export async function advanceInput($, delivery, state) {
  if (delivery.running) return
  delivery.running = true
  try {
    // Observe even without a job: otherwise a manual dialog keeps the server
    // blocked after the user closes it and no queued command can probe again.
    const input = await $.prompt.fill({ text: '', mode: 'insert' })
    const now = await $.clock.now()
    if (input.isFilled && expected(delivery.returned, now)) await ownDraft($, delivery, state, now)
    // A local command (/compact) works without a turn while its composer still fills.
    const ready = input.isFilled && state.turnId === null && !state.commands
    const observed =
      input.refusal === 'dialog'
        ? 'dialog'
        : state.turnId !== null
          ? state.compacting
            ? 'compacting'
            : 'turn'
          : state.commands
            ? 'command'
            : ready
              ? 'ready'
              : undefined
    if (observed && observed !== delivery.observed) {
      delivery.observed = observed
      state.inputObservations ??= []
      state.inputObservations.push({ sequence: (delivery.sequence = (delivery.sequence ?? 0) + 1), state: observed })
    }
    await reportSubmitted($, delivery, state)
    if (!delivery.jobs.size) return
    const [id, job] = delivery.jobs.entries().next().value
    const complete = (rejected = false) => {
      delivery.jobs.delete(id)
      finish(delivery, state, id, rejected)
    }
    // Unlike OSC negotiation, fill consults the CLI's actual dialog store.
    // Empty insert asks for readiness without replacing the user's draft.
    if (job.phase === 'ready') {
      const joins = job.command.kind === 'steer' || !!job.command.duringTurn
      const canSteer = joins && input.isFilled && input.refusal !== 'dialog'
      if (!ready && !canSteer) {
        if (input.refusal !== 'dialog' && state.turnId === null && !state.commands) {
          job.since ??= now
          if (now - job.since >= 30_000) complete(true)
          return // A missing composer is not a confirmed request for user action.
        }
        job.since = undefined
        waits(delivery, state, id, job, observed, now)
        return // Known user/turn wait has no lost-signal timeout.
      }
      job.since = undefined
      // The server types into the composer after this: whatever stands there would go with the text.
      if (job.command.kind === 'arm') {
        neverSent(delivery.returned, job.command.unsent)
        if (returning(delivery.returned, job.command.submissionId, now)) {
          if (job.waitingAt !== undefined && now - job.waitingAt < 1000) return
          // Not silence: the CLI is at work on the prompt before.
          state.inputEvents.push({ id, state: 'submitted' })
          job.waitingAt = now
          return
        }
        if (await ownDraft($, delivery, state)) return waits(delivery, state, id, job, 'draft', now)
      }
      if (!joins) state.inputEvents.push({ id, state: 'ready', sequence: delivery.sequence })
      if (job.command.kind === 'arm') {
        armed(delivery.returned, job.command)
        complete()
      } else {
        // Turn-start may take time; heartbeat/abort must keep working meanwhile.
        delivery.jobs.delete(id)
        delivery.inFlight.add(id)
        const delivered = noteDelivered(delivery.returned, job.command.text)
        void $.prompt
          .submit({ text: job.command.text, asUser: true, ...(job.command.kind === 'steer' ? { wait: false } : {}) })
          .then(
            async (result) => {
              finish(delivery, state, id, result.drop !== undefined, String(result.drop ?? ''))
              promptAnswered(delivered, result.drop !== undefined, await $.clock.now())
            },
            () => {
              finish(delivery, state, id, true)
              promptAnswered(delivered, false, now)
            },
          )
      }
    }
  } finally {
    delivery.running = false
  }
}
