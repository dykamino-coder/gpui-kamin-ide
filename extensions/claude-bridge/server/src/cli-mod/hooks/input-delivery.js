// A transport lease is not evidence that the CLI composer accepts input.
// Registration identifies the command, but the SDK does not identify its native
// surface. Every dialog therefore remains user-owned until that contract exists.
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
  if (delivery.running || !delivery.jobs.size) return
  delivery.running = true
  try {
    const [id, job] = delivery.jobs.entries().next().value
    const finish = (rejected = false) => {
      delivery.jobs.delete(id)
      remember(delivery, id)
      state.acks.push({ id, ...(rejected ? { rejected: true } : {}) })
    }
    const now = await $.clock.now()
    // Unlike OSC negotiation, fill consults the CLI's actual dialog store.
    // Empty insert asks for readiness without replacing the user's draft.
    const input = await $.prompt.fill({ text: '', mode: 'insert' })
    const ready = input.isFilled && state.turnId === null
    if (job.phase === 'ready') {
      if (!ready) {
        if (input.refusal !== 'dialog' && state.turnId === null) {
          job.since ??= now
          if (now - job.since >= 30_000) finish(true)
          return // A missing composer is not a confirmed request for user action.
        }
        job.since = undefined
        if (job.waitingAt === undefined || now - job.waitingAt >= 1000) {
          state.inputEvents.push({ id, state: 'waiting', reason: input.refusal === 'dialog' ? 'dialog' : 'turn' })
          job.waitingAt = now
        }
        return // Known user/turn wait has no lost-signal timeout.
      }
      job.since = undefined
      state.inputEvents.push({ id, state: 'ready' })
      if (job.command.kind === 'information') {
        job.phase = 'opening'
        job.since = now
        try {
          await $.command.run({ command: job.command.command })
        } catch {
          finish(true)
        }
      } else if (job.command.kind === 'arm') finish()
      else {
        // Turn-start may take time; heartbeat/abort must keep working meanwhile.
        delivery.jobs.delete(id)
        remember(delivery, id)
        void $.prompt.submit({ text: job.command.text, asUser: true }).then(
          (result) => state.acks.push({ id, ...(result.drop !== undefined ? { rejected: true } : {}) }),
          () => state.acks.push({ id, rejected: true }),
        )
      }
    } else if (job.phase === 'opening') {
      if (state.turnId !== null) finish(true)
      else if (input.refusal === 'dialog') {
        // The SDK exposes no native surface ID. A dialog observed after run
        // may already be a permission replacement: never synthesize Escape.
        state.inputEvents.push({ id, state: 'waiting', reason: 'dialog' })
        job.phase = 'closing'
        job.since = now
      } else if (now - job.since >= 30_000) finish(true)
    } else if (ready) {
      state.inputEvents.push({ id, state: 'ready' })
      finish()
    } else if (input.refusal === 'dialog' || state.turnId !== null) {
      state.inputEvents.push({ id, state: 'waiting', reason: input.refusal === 'dialog' ? 'dialog' : 'turn' })
      job.since = now
    } else if (now - job.since >= 30_000) finish(true)
  } finally {
    delivery.running = false
  }
}
