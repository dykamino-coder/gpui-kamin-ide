// Session lifecycle frames of a tab: created, started, restarted, exited, failed.
import type { ReadyHandlerCtx, ServerFrame } from './server-frame-types.js'
import type { AgentEngine } from '../session/engine-description.js'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import { ENGINE_SWITCH_STEPS } from '@kamin/bridge-contracts/engine-switch-timing'
import { readWireAnswer } from '../transport/wire-versions.js'
import { classifySessionError } from '../session/session-error-frame.js'

/** Nothing restarted: the tab stays on its engine and model, and the reason
 *  reaches the user (the chat panel shows engineNotice as a toast). */
function switchRefused(ctx: ReadyHandlerCtx, error: string): void {
  emitPageEvent(ctx.window.webContents, 'session-restarted', ctx.tabId, {
    inPlace: true,
    engineNotice: `Could not switch the agent: ${error}`,
  })
}

/** Says that the page keeps showing the engine the person picked: the chat is on
 *  `engine` (its own, when absent) only until it moves. */
const leavingFields = (ctx: ReadyHandlerCtx, engine?: AgentEngine): { leaving?: true } =>
  ctx.leavesEngine?.(engine) ? { leaving: true } : {}

/** The engine a picked one replaces ended with `error`: that does not undo the pick. */
function pickAfterEnd(ctx: ReadyHandlerCtx, error: string): void {
  if (ctx.leavesEngine?.() && !ctx.pickGoesOn?.()) switchRefused(ctx, error)
}

/** A server that does not end its replay with `session:open-requests`. */
const REPLAY_MS = 1000

/** Before the page sees the chat connected: the turn it remembers is not known to run. */
function workReturned(ctx: ReadyHandlerCtx, sessionId: string, lastStop?: string | null): void {
  ctx.activity?.stop.back(lastStop)
  const update = ctx.activity?.returned(sessionId)
  if (!update) return
  emitPageEvent(ctx.window.webContents, 'session:activity', ctx.tabId, update)
  // A server that names the last Stop also says when it has sent all: it is waited for.
  if (lastStop === undefined) setTimeout(() => workSettled(ctx, true), REPLAY_MS)
}

export function workSettled(ctx: ReadyHandlerCtx, silent = false): void {
  const update = ctx.activity?.settled(silent)
  if (update) emitPageEvent(ctx.window.webContents, 'session:activity', ctx.tabId, update)
}

/** Handles a session lifecycle frame; false when the frame is not one. */
export function sessionFrame(msg: ServerFrame, ctx: ReadyHandlerCtx): boolean {
  const rules = ctx.rules
  switch (msg.type) {
    case 'session:created': {
      // A server answering with a session wire this client does not speak:
      // refused and shown, never read as a session.
      const wire = readWireAnswer('session', msg.wire)
      if (!wire.ok) {
        ctx.holdRefusal(wire.refusal.message)
        ctx.terminateSessionWithError(wire.refusal.message, false)
        break
      }
      // NOTE: do NOT send `{compacted:true}` here. session:created fires on
      // every reconnect/restart; renderer's appendJsonlEntries already
      // dedupes by uuid, so a replay of cached entries is a no-op when the
      // tab already has them. Sending compacted=true wiped the chat and
      // caused a visible flash before replay re-populated. Real CLI
      // compaction is handled server-side via jsonl:status compacted:true.
      emitPageEvent(ctx.window.webContents, 'jsonl-status', ctx.tabId, { status: 'searching' })
      // ConnectionManager intercepts both no-session and legacy not-found
      // replies before this successful-session path.
      ctx.noteIdentityConfirmed()
      // Retire the previous turn before the new CLI chooses its activity
      // source. This is no completion and must not trigger an idle toast.
      const idle = !msg.reattached && ctx.activity?.replace(msg.sessionId)
      if (idle) {
        emitPageEvent(ctx.window.webContents, 'session:activity', ctx.tabId, idle)
        ctx.notifyActivity(false, true)
      }
      if (msg.reattached) workReturned(ctx, msg.sessionId, msg.lastStop)
      const inputBytes = (msg as { inputBytes?: unknown }).inputBytes
      ctx.setState({
        status: 'authenticated',
        sessionId: msg.sessionId,
        ...(Number.isSafeInteger(inputBytes) && (inputBytes as number) > 0 ? { inputBytes: inputBytes as number } : {}),
      })
      const settingsDir = msg.settingsDir
      if (settingsDir) ctx.setSettingsDir(settingsDir)
      const engine = rules.isAgentEngine(msg.engine) ? msg.engine : undefined
      const engineNotice = typeof msg.engineNotice === 'string' && msg.engineNotice ? msg.engineNotice : undefined
      const leaving = leavingFields(ctx, engine)
      if (msg.effort || msg.model || engine || engineNotice) {
        emitPageEvent(ctx.window.webContents, 'session-restarted', ctx.tabId, {
          sessionId: msg.sessionId,
          effort: msg.effort,
          model: msg.model,
          ...(engine ? { engine } : {}),
          ...(engineNotice ? { engineNotice } : {}),
          ...leaving,
        })
      }
      // Asked twice over lost connections, and the chat has not moved: it is not asked again.
      if (ctx.givesUpPick?.(engine)) switchRefused(ctx, 'the connection was lost before the server answered.')
      // Engine first: switching engines resets engine-owned permission/collaboration
      // state, so the new engine's values must be recorded after the engine update.
      ctx.noteSessionEngine?.(engine, msg.model)
      ctx.noteClaudePermissions?.(undefined)
      ctx.noteCollaboration?.(rules.isCollaborationState(msg.codexCollaboration) ? msg.codexCollaboration : undefined)
      ctx.notifySessionInfo(msg.effort, msg.model)
      ctx.notifyAuthenticated()
      break
    }

    // The CLI of a chat shown before it ran (session:created + cliPending)
    // started: its settings, engine and owner arrive now. The transcript the
    // chat already shows goes on; nothing is searched again.
    case 'session:started': {
      ctx.setState({ status: 'authenticated', sessionId: msg.sessionId })
      if (msg.settingsDir) ctx.setSettingsDir(msg.settingsDir)
      const engine = rules.isAgentEngine(msg.engine) ? msg.engine : undefined
      emitPageEvent(ctx.window.webContents, 'session-restarted', ctx.tabId, {
        sessionId: msg.sessionId,
        effort: msg.effort,
        model: msg.model,
        ...(engine ? { engine } : {}),
        ...leavingFields(ctx, engine),
      })
      ctx.noteSessionEngine?.(engine, msg.model)
      ctx.noteClaudePermissions?.(undefined)
      ctx.noteCollaboration?.(rules.isCollaborationState(msg.codexCollaboration) ? msg.codexCollaboration : undefined)
      ctx.notifySessionInfo(msg.effort, msg.model)
      break
    }

    case 'session:output':
      ctx.consoleOutput(msg.data, msg.total, msg.screen)
      break

    case 'session:exit':
      emitPageEvent(ctx.window.webContents, 'pty-exit', ctx.tabId, msg.code)
      ctx.setState({ status: 'disconnected' })
      // Break the ghost-resume blink BEFORE the reconnect: if this was a resume
      // that authenticated then died fast, drop the dead conversationId so the
      // next attempt starts fresh instead of re-resuming the same dead id.
      ctx.noteSessionExit(msg.code)
      // Session ended — schedule reconnect so user can start a new session.
      if (!ctx.isIntentionallyDisconnected()) ctx.scheduleReconnect()
      pickAfterEnd(ctx, 'The agent stopped.')
      break

    case 'session:error': {
      const refused = classifySessionError(msg)
      if (refused.kind === 'configuration') ctx.rejectConfiguration(refused.error)
      else if (refused.kind === 'action')
        emitPageEvent(ctx.window.webContents, 'session-restarted', ctx.tabId, { inPlace: true, engineNotice: refused.error, ...leavingFields(ctx) })
      else {
        // The server says the same start would be refused again: keep the
        // reason on the tab instead of starting a session per retry.
        // So does this client, after several refused starts in a row.
        ctx.noteRefusal(refused.error, refused.retry)
        ctx.terminateSessionWithError(refused.error, refused.awaitClosed, refused.engineRefusal)
        pickAfterEnd(ctx, refused.error)
      }
      break
    }

    case 'session:model-changed':
      // The model changed in the running PTY (/model): the session is the same,
      // so the replay and the journal cache stay and only the labels change.
      emitPageEvent(ctx.window.webContents, 'session-restarted', ctx.tabId, {
        sessionId: msg.sessionId,
        effort: msg.effort,
        model: msg.model,
        // The PTY was not restarted, so the console is not cleared. The server
        // says so; an older server does not, and that reads as a real restart
        // (INC-2026-0053).
        inPlace: msg.inPlace === true,
      })
      ctx.notifySessionInfo(msg.effort, msg.model)
      break

    case 'session:restarted': {
      // An engine switch that goes on from the chat shown keeps its records.
      if (msg.historyKept !== true) ctx.clearJsonlCache()
      ctx.setState({ status: 'authenticated', sessionId: msg.sessionId })
      // An engine switch keeps the chat: the tab now runs the other engine.
      const engine = rules.isAgentEngine(msg.engine) ? msg.engine : undefined
      // The chat woke on its own engine before the server read the pick of another.
      const leaving = !msg.engineSwitch && engine ? leavingFields(ctx, engine) : {}
      emitPageEvent(ctx.window.webContents, 'session-restarted', ctx.tabId, {
        sessionId: msg.sessionId,
        effort: msg.effort,
        model: msg.model,
        ...(engine ? { engine } : {}),
        ...rules.switchTimingFields(msg.engineSwitch),
        ...(msg.engineNotice ? { engineNotice: msg.engineNotice } : {}),
        ...leaving,
      })
      if (engine) ctx.noteSessionEngine?.(engine, msg.model)
      ctx.noteClaudePermissions?.(undefined)
      ctx.noteCollaboration?.(rules.isCollaborationState(msg.codexCollaboration) ? msg.codexCollaboration : undefined)
      // The chat runs the engine it names: a switch (with or without its timing) is over.
      if ((msg.engineSwitch || engine) && !leaving.leaving) ctx.settleEngineSwitch?.(true)
      ctx.notifySessionInfo(msg.effort, msg.model)
      break
    }

    case 'session:engine-switch-progress':
      // A step the page shows beside its pick; one this client does not know is left out.
      if (ENGINE_SWITCH_STEPS.includes(msg.step))
        emitPageEvent(ctx.window.webContents, 'engine-switch-progress', ctx.tabId, { step: msg.step })
      break

    case 'session:engine-switch-failed':
      ctx.settleEngineSwitch?.(false)
      switchRefused(ctx, msg.error)
      break
    default:
      return false
  }
  return true
}
