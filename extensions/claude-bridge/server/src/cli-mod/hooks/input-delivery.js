// A transport lease is not evidence that the CLI composer accepts input.
// Every dialog remains user-owned. Informational chat commands never reach here.
export function createInputDelivery() {
  return { jobs: new Map(), completed: new Set(), running: false }
}

export function enqueueInput(delivery, command) {
  if (!delivery.jobs.has(command.id) && !delivery.completed.has(command.id))
    delivery.jobs.set(command.id, { command, phase: 'ready', since: undefined })
}

function remember(delivery, id) {
  delivery.completed.add(id)
  if (delivery.completed.size > 512) delivery.completed.delete(delivery.completed.values().next().value)
}

export async function advanceInput($, delivery, state) {
  if (delivery.running) return
  delivery.running = true
  try {
    // Observe even without a job: otherwise a manual dialog keeps the server
    // blocked after the user closes it and no queued command can probe again.
    const input = await $.prompt.fill({ text: '', mode: 'insert' })
    const ready = input.isFilled && state.turnId === null
    const observed =
      input.refusal === 'dialog' ? 'dialog' : state.turnId !== null ? 'turn' : ready ? 'ready' : undefined
    if (observed && observed !== delivery.observed) {
      delivery.observed = observed
      state.inputObservations ??= []
      state.inputObservations.push({ sequence: (delivery.sequence = (delivery.sequence ?? 0) + 1), state: observed })
    }
    if (!delivery.jobs.size) return
    const [id, job] = delivery.jobs.entries().next().value
    const finish = (rejected = false) => {
      delivery.jobs.delete(id)
      remember(delivery, id)
      state.acks.push({ id, ...(rejected ? { rejected: true } : {}) })
    }
    const now = await $.clock.now()
    // Unlike OSC negotiation, fill consults the CLI's actual dialog store.
    // Empty insert asks for readiness without replacing the user's draft.
    if (job.phase === 'ready') {
      const canSteer = job.command.kind === 'steer' && input.isFilled && input.refusal !== 'dialog'
      if (!ready && !canSteer) {
        if (input.refusal !== 'dialog' && state.turnId === null) {
          job.since ??= now
          if (now - job.since >= 30_000) finish(true)
          return // A missing composer is not a confirmed request for user action.
        }
        job.since = undefined
        if (job.waitingAt === undefined || now - job.waitingAt >= 1000) {
          state.inputEvents.push({
            id,
            state: 'waiting',
            reason: input.refusal === 'dialog' ? 'dialog' : 'turn',
            sequence: delivery.sequence,
          })
          job.waitingAt = now
        }
        return // Known user/turn wait has no lost-signal timeout.
      }
      job.since = undefined
      if (job.command.kind !== 'steer') state.inputEvents.push({ id, state: 'ready', sequence: delivery.sequence })
      if (job.command.kind === 'arm') finish()
      else {
        // Turn-start may take time; heartbeat/abort must keep working meanwhile.
        delivery.jobs.delete(id)
        remember(delivery, id)
        void $.prompt
          .submit({ text: job.command.text, asUser: true, ...(job.command.kind === 'steer' ? { wait: false } : {}) })
          .then(
            (result) => state.acks.push({ id, ...(result.drop !== undefined ? { rejected: true } : {}) }),
            () => state.acks.push({ id, rejected: true }),
          )
      }
    }
  } finally {
    delivery.running = false
  }
}
