// A transport lease is not evidence that the CLI composer accepts input.
// Every dialog remains user-owned. Informational chat commands never reach here.
export function createInputDelivery() {
  return { jobs: new Map(), completed: new Map(), inFlight: new Set(), running: false }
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

function finish(delivery, state, id, rejected = false, stopped = false) {
  const ack = { id, ...(rejected ? { rejected: true } : {}), ...(stopped ? { stopped: true } : {}) }
  delivery.inFlight.delete(id)
  delivery.completed.set(id, ack)
  if (delivery.completed.size > 512) delivery.completed.delete(delivery.completed.keys().next().value)
  state.acks.push(ack)
}

export async function advanceInput($, delivery, state) {
  if (delivery.running) return
  delivery.running = true
  try {
    // Observe even without a job: otherwise a manual dialog keeps the server
    // blocked after the user closes it and no queued command can probe again.
    const input = await $.prompt.fill({ text: '', mode: 'insert' })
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
    if (!delivery.jobs.size) return
    const [id, job] = delivery.jobs.entries().next().value
    const complete = (rejected = false) => {
      delivery.jobs.delete(id)
      finish(delivery, state, id, rejected)
    }
    const now = await $.clock.now()
    // Unlike OSC negotiation, fill consults the CLI's actual dialog store.
    // Empty insert asks for readiness without replacing the user's draft.
    if (job.phase === 'ready') {
      const canSteer = job.command.kind === 'steer' && input.isFilled && input.refusal !== 'dialog'
      if (!ready && !canSteer) {
        if (input.refusal !== 'dialog' && state.turnId === null && !state.commands) {
          job.since ??= now
          if (now - job.since >= 30_000) complete(true)
          return // A missing composer is not a confirmed request for user action.
        }
        job.since = undefined
        if (job.waitingAt === undefined || now - job.waitingAt >= 1000) {
          state.inputEvents.push({
            id,
            state: 'waiting',
            reason: input.refusal === 'dialog' ? 'dialog' : state.turnId === null ? 'command' : 'turn',
            sequence: delivery.sequence,
          })
          job.waitingAt = now
        }
        return // Known user/turn wait has no lost-signal timeout.
      }
      job.since = undefined
      if (job.command.kind !== 'steer') state.inputEvents.push({ id, state: 'ready', sequence: delivery.sequence })
      if (job.command.kind === 'arm') complete()
      else {
        // Turn-start may take time; heartbeat/abort must keep working meanwhile.
        delivery.jobs.delete(id)
        delivery.inFlight.add(id)
        void $.prompt
          .submit({ text: job.command.text, asUser: true, ...(job.command.kind === 'steer' ? { wait: false } : {}) })
          .then(
            (result) => finish(delivery, state, id, result.drop !== undefined, STOPPED.test(String(result.drop))),
            () => finish(delivery, state, id, true),
          )
      }
    }
  } finally {
    delivery.running = false
  }
}
