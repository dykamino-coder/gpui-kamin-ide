// Session lifecycle frames of a tab: created, started, restarted, exited, failed.
import type { ReadyHandlerCtx, ServerFrame } from './server-frame-types.js'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import { ENGINE_SWITCH_STEPS } from '@kamin/bridge-contracts/engine-switch-timing'
import { readWireAnswer } from '../transport/wire-versions.js'
import { classifySessionError } from '../session/session-error-frame.js'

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
      ctx.resetReconnectAttempt()
      ctx.noteSessionCreated()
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
      const inputBytes = (msg as { inputBytes?: unknown }).inputBytes
      ctx.setState({
        status: 'authenticated',
        sessionId: msg.sessionId,
        ...(Number.isSafeInteger(inputBytes) && (inputBytes as number) > 0 ? { inputBytes: inputBytes as number } : {}),
      })
      const settingsDir = (msg as any).settingsDir
      if (settingsDir) ctx.setSettingsDir(settingsDir)
      const engine = rules.isAgentEngine(msg.engine) ? msg.engine : undefined
      const engineNotice = typeof msg.engineNotice === 'string' && msg.engineNotice ? msg.engineNotice : undefined
      if (msg.effort || msg.model || engine || engineNotice) {
        emitPageEvent(ctx.window.webContents, 'session-restarted', ctx.tabId, {
          sessionId: msg.sessionId,
          effort: msg.effort,
          model: msg.model,
          ...(engine ? { engine } : {}),
          ...(engineNotice ? { engineNotice } : {}),
        })
      }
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
      })
      ctx.noteSessionEngine?.(engine, msg.model)
      ctx.noteClaudePermissions?.(undefined)
      ctx.noteCollaboration?.(rules.isCollaborationState(msg.codexCollaboration) ? msg.codexCollaboration : undefined)
      ctx.notifySessionInfo(msg.effort, msg.model)
      break
    }

    case 'session:output': {
      const mark = ctx.markConsoleFrame?.(msg.total)
      if (mark === undefined) emitPageEvent(ctx.window.webContents, 'pty-output', ctx.tabId, msg.data)
      else emitPageEvent(ctx.window.webContents, 'pty-output', ctx.tabId, msg.data, mark)
      break
    }

    case 'session:exit':
      emitPageEvent(ctx.window.webContents, 'pty-exit', ctx.tabId, msg.code)
      ctx.setState({ status: 'disconnected' })
      // Break the ghost-resume blink BEFORE the reconnect: if this was a resume
      // that authenticated then died fast, drop the dead conversationId so the
      // next attempt starts fresh instead of re-resuming the same dead id.
      ctx.noteSessionExit()
      // Session ended — schedule reconnect so user can start a new session.
      if (!ctx.isIntentionallyDisconnected()) ctx.scheduleReconnect()
      break

    case 'session:error': {
      const refused = classifySessionError(msg)
      if (refused.kind === 'configuration') ctx.rejectConfiguration(refused.error)
      else if (refused.kind === 'action')
        emitPageEvent(ctx.window.webContents, 'session-restarted', ctx.tabId, { inPlace: true, engineNotice: refused.error })
      else {
        // The server says the same start would be refused again: keep the
        // reason on the tab instead of starting a session per retry.
        if (!refused.retry) ctx.holdRefusal(refused.error)
        ctx.terminateSessionWithError(refused.error, refused.awaitClosed)
      }
      break
    }

    case 'session:model-changed':
      // Горячая смена модели (/model в живой PTY): sessionId прежний, реплей
      // и JSONL-кэш НЕ трогаем — обновляем только UI-плашки.
      emitPageEvent(ctx.window.webContents, 'session-restarted', ctx.tabId, {
        sessionId: msg.sessionId,
        effort: msg.effort,
        model: msg.model,
        // PTY не перезапускался — консоль чистить нечего. Признак несёт
        // сервер; его отсутствие (сервер старого образца) читается как
        // настоящий перезапуск, то есть прежнее поведение (INC-2026-0053).
        inPlace: msg.inPlace === true,
      })
      ctx.notifySessionInfo(msg.effort, msg.model)
      break

    case 'session:restarted': {
      ctx.resetReconnectAttempt()
      // An engine switch that goes on from the chat shown keeps its records.
      if (msg.historyKept !== true) ctx.clearJsonlCache()
      ctx.setState({ status: 'authenticated', sessionId: msg.sessionId })
      // An engine switch keeps the chat: the tab now runs the other engine.
      const engine = rules.isAgentEngine(msg.engine) ? msg.engine : undefined
      emitPageEvent(ctx.window.webContents, 'session-restarted', ctx.tabId, {
        sessionId: msg.sessionId,
        effort: msg.effort,
        model: msg.model,
        ...(engine ? { engine } : {}),
        ...rules.switchTimingFields(msg.engineSwitch),
        ...(msg.engineNotice ? { engineNotice: msg.engineNotice } : {}),
      })
      if (engine) ctx.noteSessionEngine?.(engine, msg.model)
      ctx.noteClaudePermissions?.(undefined)
      ctx.noteCollaboration?.(rules.isCollaborationState(msg.codexCollaboration) ? msg.codexCollaboration : undefined)
      // The chat runs the engine it names: a switch (with or without its timing) is over.
      if (msg.engineSwitch || engine) ctx.settleEngineSwitch?.(true)
      ctx.notifySessionInfo(msg.effort, msg.model)
      break
    }

    case 'session:engine-switch-progress':
      // A step the page shows beside its pick; one this client does not know is left out.
      if (ENGINE_SWITCH_STEPS.includes(msg.step))
        emitPageEvent(ctx.window.webContents, 'engine-switch-progress', ctx.tabId, { step: msg.step })
      break

    case 'session:engine-switch-failed':
      // Nothing restarted: the tab stays on its engine and model, and the
      // reason reaches the user (the chat panel shows engineNotice as a toast).
      ctx.settleEngineSwitch?.(false)
      emitPageEvent(ctx.window.webContents, 'session-restarted', ctx.tabId, {
        inPlace: true,
        engineNotice: `Could not switch the agent: ${msg.error}`,
      })
      break
    default:
      return false
  }
  return true
}
