// Runs inside Claude Code's mod sandbox: all effects go through the engine.
// The session transport: prompts in, turn lifecycle out. Read receipts need no
// handler here: the server finds each stored prompt row in the transcript, and a
// handler on every transcript append would cost each tool call (session.append).
import { boxChanged, carriesNote, noteSent } from './composer.js'
import { exchange, tick } from './exchange.js'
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
import { firstDropped, storeRewind } from './rewind.js'
import { CLI_MOD_VERSION } from './version.js'
import { moduleRequest, STOPPED_BEFORE_RUN } from './protocol.js'
/** @typedef {import('./exchange.js').State} State */

/** The server must know before the CLI asks for the summary, which is not an
 * answer for the chat. A lost report leaves the server its own recognition.
 * @param {import('claude-code').EngineInterface} $ @param {State} state @param {string | undefined} agentId @param {boolean} open */
async function reportCompaction($, state, agentId, open) {
  if (!state.active) return
  if (!agentId) state.summarizing = open
  await moduleRequest($, state, '/compaction', { agentId: agentId ?? null, open }).catch(() => {})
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
    noteSent(returned, delivered)
    void $.clock.now().then((now) => hooksStarted(delivered, now))
    try {
      const result = await answerOrStop(
        returned,
        delivered,
        () => next(delivered.exact === undefined || delivered.exact === e.text ? e : { ...e, text: delivered.exact }),
        STOPPED_BEFORE_RUN,
      )
      const dropped = result?.drop !== undefined
      // The CLI's record of a refusal does not quote a text that was changed here.
      if (dropped && delivered.exact !== undefined) state.acks.push({ refused: delivered.submission })
      promptAnswered(delivered, dropped)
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
      const note = carriesNote(state.inputDelivery.returned, e, state.inputDelivery.observed === 'dialog')
      if (note) state.notes.push(note)
      // The server waits for this one to press Enter. A dialog that has come meanwhile is told first.
      if (state.inputDelivery.returned.stood) void tick($, state)
    }
    return next(e)
  })
  on('session.load', async ($, e, next) => {
    const from = state.active ? await firstDropped($, e) : undefined
    const result = await next(e)
    if (from !== undefined && result?.id === e.id) await storeRewind($, from)
    return result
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
