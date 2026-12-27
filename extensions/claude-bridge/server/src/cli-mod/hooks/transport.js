// Runs inside Claude Code's mod sandbox: all effects go through the engine.
// The session transport: prompts in, turn lifecycle out. Read receipts need no
// handler here: the server finds each stored prompt row in the transcript, and a
// handler on every transcript append would cost each tool call (session.append).
import { createInputDelivery, enqueueInput, advanceInput, stopInput } from './input-delivery.js'
import { boxChanged, carriesNote, takeParts } from './composer.js'
import {
  answeredAt,
  answerOrStop,
  deliveredPrompt,
  hooksCut,
  hooksStarted,
  leftComposer,
  otherDropped,
  promptAnswered,
  stopRead,
  turnEnded,
  turnStarted,
} from './returned-text.js'
import { CLI_MOD_VERSION } from './version.js'
import { moduleRequest, readModuleAnswer, STOPPED_BEFORE_RUN } from './protocol.js'
/** @typedef {{id: number, rejected?: boolean, stopped?: boolean, untaken?: boolean, returned?: string} | {returned: string} | {stood: string}} Ack */
/** `submissionId`: the message the turn belongs to, when Bridge sent it.
 * @typedef {{turnId: string | null, submissionId?: string}} Turn */
/** @typedef {{turnId: string | null, commands: number, compacting: boolean, summarizing: boolean, active: boolean, polling: boolean, waiting: boolean, reporting: boolean, emptyPolls: number, socketPath: string, session: string, instance: string, version: string, acks: Ack[], turns: Turn[], notes: {text: string, again: boolean}[], inputEvents: {id: number, state: string, sequence?: number}[], inputObservations: {sequence: number, state: string}[], inputDelivery: ReturnType<typeof createInputDelivery>, conditionEnabled: boolean, conditionSeen: string | null, conditionSequence: number, conditionAgents: Map<string, Set<{agentId?: string}>>, conditionLocal: {marker?: string, value: string} | null}} State */

/** @param {import('claude-code').EngineInterface} $ @param {State} state @param {string} route @param {boolean} [wait] @param {boolean} [recover] */
export async function exchange($, state, route, wait = false, recover = true) {
  const acks = state.acks.splice(0)
  const turns = state.turns.splice(0)
  const notes = state.notes.splice(0)
  const inputEvents = state.inputEvents.splice(0)
  const inputObservations = state.inputObservations.splice(0)
  try {
    const request = (path) =>
      moduleRequest($, state, path, {
        turnId: state.turnId,
        acks,
        turns,
        notes,
        inputEvents,
        inputObservations,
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
async function tick($, state) {
  if (!state.active) return
  await advanceInput($, state.inputDelivery, state).catch(() => {
    /* A missing signal never grants delivery. */
  })
  return report($, state)
}

/** @param {import('claude-code').EngineInterface} $ @param {State} state */
function report($, state) {
  const { acks, turns, notes, inputEvents, inputObservations } = state
  const news = [acks, turns, notes, inputEvents, inputObservations].some((reports) => reports.length)
  if (state.polling) {
    if (!state.waiting || state.reporting || !news) return
    state.reporting = true
    return poll($, state, false).finally(() => {
      state.reporting = false
    })
  }
  state.polling = true
  state.waiting = !news && state.emptyPolls >= IDLE_POLLS
  return poll($, state, state.waiting).finally(() => {
    state.polling = false
    state.waiting = false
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
      } else if (command.kind === 'stop') {
        stopInput(state.inputDelivery, command, state)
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
  } catch {
    // Keep unsent reports for the next tick after a temporary transport loss.
  }
}

/** The server must know before the CLI asks for the summary, which is not an
 * answer for the chat. A lost report leaves the server its own recognition.
 * @param {import('claude-code').EngineInterface} $ @param {State} state @param {string | undefined} agentId @param {boolean} open */
async function reportCompaction($, state, agentId, open) {
  if (!state.active) return
  if (!agentId) state.summarizing = open
  await moduleRequest($, state, '/compaction', { agentId: agentId ?? null, open }).catch(() => {})
}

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
    inputDelivery: createInputDelivery(),
    conditionEnabled: false,
    conditionSeen: null,
    conditionSequence: 0,
    conditionAgents: new Map(),
    conditionLocal: null,
  }
}

/** @param {Parameters<import('claude-code').Register>[0]} on @param {State} state */
export function registerTransport(on, state) {
  on('session.start', async ($, e, next) => {
    if (!e.isInteractive || e.surface !== 'terminal') return next(e)
    state.socketPath = (await $.env.get('BRIDGE_CLI_MOD_SOCKET')) ?? ''
    state.session = (await $.env.get('BRIDGE_CLI_MOD_SESSION')) ?? ''
    state.version = (await $.session.version()).version
    if (!state.socketPath || !state.session || state.version !== CLI_MOD_VERSION) return next(e)
    state.instance = `${await $.clock.now()}-${Math.random()}`
    try {
      await exchange($, state, '/hello')
      state.active = true
      state.conditionEnabled = (await $.env.get('BRIDGE_CLI_MOD_HOOK_CONDITIONS')) === '1'
      $.clock.every(100, () => tick($, state))
    } catch {
      // Missing listener, incompatible protocol or policy refusal: fail open.
    }
    return next(e)
  })
  // Compaction and other local commands have no turn: this is their only start and end.
  on('command.run', async ($, e, next) => {
    state.commands++
    leftComposer(state.inputDelivery.returned)
    try {
      return await next(e)
    } finally {
      state.commands--
      // A /compact that failed has no PostCompact.
      if (state.summarizing && state.turnId === null) await reportCompaction($, state, undefined, false)
    }
  })
  // The turn's own compaction: ending the turn drops it, and the next message starts it again.
  on('classic.PreCompact', async ($, e, next) => {
    if (!e.agent_id) state.compacting = e.trigger === 'auto'
    await reportCompaction($, state, e.agent_id, true)
    return next(e)
  })
  on('classic.PostCompact', async ($, e, next) => {
    if (!e.agent_id) state.compacting = false
    await reportCompaction($, state, e.agent_id, false)
    return next(e)
  })
  // The prompts the server typed into the composer: the CLI can give them back there.
  on('prompt.submit', async ($, e, next) => {
    if (!state.active) return next(e)
    const { returned } = state.inputDelivery
    const delivered = deliveredPrompt(returned, e)
    if (!delivered) {
      const result = await next(e)
      if (result?.drop !== undefined) otherDropped(returned, e.text)
      return result
    }
    void $.clock.now().then((now) => hooksStarted(delivered, now))
    try {
      const result = await answerOrStop(returned, delivered, () => next(e), STOPPED_BEFORE_RUN)
      promptAnswered(delivered, result?.drop !== undefined)
      void $.clock.now().then((now) => answeredAt(delivered, now))
      return result
    } catch (error) {
      void $.clock.now().then((now) => hooksCut(delivered, now))
      throw error
    }
  })
  on('prompt.change', ($, e, next) => {
    if (state.active) {
      boxChanged(state.inputDelivery.returned, e)
      const note = carriesNote(state.inputDelivery.returned, e)
      if (note) state.notes.push(note)
      // The server waits for this one to press Enter. A dialog that has come meanwhile is told first.
      if (state.inputDelivery.returned.stood) void tick($, state)
    }
    return next(e)
  })
  on('turn.start', ($, e, next) => {
    if (!e.agentId) {
      state.turnId = e.turnId
      const submissionId = turnStarted(state.inputDelivery.returned, e.turnId, e.text)
      if (state.active) state.turns.push({ turnId: e.turnId, ...(submissionId ? { submissionId } : {}) })
    }
    return next(e)
  })
  on('turn.complete', ($, e, next) => {
    const { returned } = state.inputDelivery
    if (!e.agentId && turnEnded(returned, e)) {
      const read = () => stopRead(returned)
      void $.prompt.read().then(read, read)
    }
    if (!e.agentId && state.turnId === e.turnId) {
      state.turnId = null
      state.compacting = false
      if (state.active) state.turns.push({ turnId: null })
    }
    return next(e)
  })
}
