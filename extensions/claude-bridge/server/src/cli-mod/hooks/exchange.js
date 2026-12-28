// The module's talk with the server: what it knows of the session, its reports, and the poll that
// brings the commands. All effects go through the engine (`$`).
import { createInputDelivery, enqueueInput, advanceInput, stopInput } from './input-delivery.js'
import { fillArmed, takeParts } from './composer.js'
import { moduleRequest, readModuleAnswer } from './protocol.js'
/** @typedef {{id: number, rejected?: boolean, stopped?: boolean, untaken?: boolean, draft?: boolean, returned?: string} | {returned: string} | {refused?: string} | {stood: string}} Ack */
/** `submissionId`: the message the turn belongs to, when Bridge sent it.
 * @typedef {{turnId: string | null, submissionId?: string}} Turn */
/** @typedef {{turnId: string | null, commands: number, compacting: boolean, summarizing: boolean, active: boolean, polling: boolean, waiting: boolean, reporting: boolean, emptyPolls: number, socketPath: string, session: string, instance: string, version: string, acks: Ack[], turns: Turn[], notes: {text: string, again: boolean}[], inputEvents: {id: number, state: string, sequence?: number}[], inputObservations: {sequence: number, state: string}[], composer?: 'watched' | 'empty', inputDelivery: ReturnType<typeof createInputDelivery>, conditionEnabled: boolean, conditionSeen: string | null, conditionSequence: number, conditionAgents: Map<string, Set<{agentId?: string}>>, conditionLocal: {marker?: string, value: string} | null}} State */

/** @returns {State} */
export function createState() {
  return {
    turnId: null,
    commands: 0,
    compacting: false,
    summarizing: false,
    active: false,
    polling: false,
    waiting: false,
    reporting: false,
    emptyPolls: 0,
    socketPath: '',
    session: '',
    instance: '',
    version: '',
    acks: [],
    turns: [],
    notes: [],
    inputEvents: [],
    inputObservations: [],
    // The server asked to hear once when the composer holds no text; it is told, not timed.
    composer: undefined,
    inputDelivery: createInputDelivery(),
    conditionEnabled: false,
    conditionSeen: null,
    conditionSequence: 0,
    conditionAgents: new Map(),
    conditionLocal: null,
  }
}

/** @param {import('claude-code').EngineInterface} $ @param {State} state @param {string} route @param {boolean} [wait] @param {boolean} [recover] */
export async function exchange($, state, route, wait = false, recover = true) {
  const acks = state.acks.splice(0)
  const turns = state.turns.splice(0)
  const notes = state.notes.splice(0)
  const inputEvents = state.inputEvents.splice(0)
  const inputObservations = state.inputObservations.splice(0)
  const { composer } = state
  try {
    const request = (path) =>
      moduleRequest($, state, path, {
        turnId: state.turnId,
        acks,
        turns,
        notes,
        inputEvents,
        inputObservations,
        composer,
        // The server holds an idle poll open until a command arrives (long poll).
        ...(wait && path === '/poll' ? { wait: true } : {}),
      })
    const response = await request(route)
    if (response.status === 409 && route !== '/hello' && recover) {
      // A suspended CLI can outlive the server's lease. Register the SAME
      // instance again; retained input jobs and completed ids must survive.
      const hello = await request('/hello')
      if (!hello.ok) throw new Error('Bridge transport registration unavailable')
      // /hello accepted these reports. A failed subsequent poll must not
      // restore them, nor replay a prompt already claimed by this module.
      acks.length = turns.length = notes.length = inputEvents.length = inputObservations.length = 0
      return await exchange($, state, route, wait, false)
    }
    if (!response.ok) throw new Error('Bridge transport unavailable')
    if (composer === 'empty' && state.composer === composer) state.composer = undefined
    return readModuleAnswer(response)
  } catch (error) {
    state.acks.unshift(...acks)
    state.turns.unshift(...turns)
    state.notes.unshift(...notes)
    state.inputEvents.unshift(...inputEvents)
    state.inputObservations.unshift(...inputObservations)
    if (state.acks.length + state.turns.length + state.inputEvents.length + state.inputObservations.length > 512)
      state.active = false
    throw error
  }
}

/** Empty answers in a row after which the module stops asking every period
 * and lets the server hold its poll open (long poll). */
const IDLE_POLLS = 5

/** One period, one exchange, as before; once idle the exchange is a long poll.
 * Acks and turns raised while that poll is held go out at once on a
 * second request instead of waiting behind it.
 * @param {import('claude-code').EngineInterface} $ @param {State} state */
export async function tick($, state) {
  if (!state.active) return
  await advanceInput($, state.inputDelivery, state).catch(() => {
    /* A missing signal never grants delivery. */
  })
  return report($, state)
}

/** @param {import('claude-code').EngineInterface} $ @param {State} state */
function report($, state) {
  const { acks, turns, notes, inputEvents, inputObservations } = state
  const news =
    [acks, turns, notes, inputEvents, inputObservations].some((reports) => reports.length) || state.composer === 'empty'
  if (state.polling) {
    if (!state.waiting || state.reporting || !news) return
    state.reporting = true
    return poll($, state, false).finally(() => {
      state.reporting = false
    })
  }
  state.polling = true
  state.waiting = !news && state.emptyPolls >= IDLE_POLLS
  return poll($, state, state.waiting)
    .finally(() => {
      state.polling = false
      state.waiting = false
    })
    .then((answers) => {
      // The server goes on with a message only at the answer to a command.
      if (answers && state.acks.length) return report($, state)
    })
}

/** @param {import('claude-code').EngineInterface} $ @param {State} state @param {boolean} wait */
async function poll($, state, wait) {
  if (state.acks.length + state.turns.length) state.emptyPolls = 0
  try {
    const { commands } = await exchange($, state, '/poll', wait)
    if (commands.length) state.emptyPolls = 0
    else if (!wait) state.emptyPolls++
    for (const command of commands) {
      if (command.kind === 'submit' || command.kind === 'steer' || command.kind === 'arm') {
        enqueueInput(state.inputDelivery, command, state)
      } else if (command.kind === 'composer') {
        state.composer = 'watched'
      } else if (command.kind === 'stop') {
        stopInput(state.inputDelivery, command, state)
      } else if (command.kind === 'fill') {
        await fillArmed($, state.inputDelivery.returned, command.submissionId)
        state.acks.push({ id: command.id })
      } else if (command.kind === 'take') {
        takeParts(state.inputDelivery.returned, command)
      } else if (command.kind === 'abort' && typeof command.turnId === 'string') {
        void $.turn.abort({ turnId: command.turnId }).then(
          () => state.acks.push({ id: command.id }),
          () => state.acks.push({ id: command.id, rejected: true }),
        )
      }
    }
    await advanceInput($, state.inputDelivery, state)
    return commands.length > 0
  } catch {
    // Keep unsent reports for the next tick after a temporary transport loss.
  }
}
