import { WebSocket as WS } from 'ws'
import { noteSegmentModel } from '../conversation/conversation'
import { engineOrLegacy } from '../engine/engines'
import { debugLog, errorLog } from '../logging'
import type { PtySession } from '../types/pty'
import { bridgeWrite } from './bridge-command-journal'
import { publishClaudePermissions } from './claude-permissions'
import { deferSettings } from './deferred-settings'
import { rememberEffortSelection } from './effort-selection'
import { type SettingsOutcome } from './engine-driver'
import { engineDriver } from './engine-drivers'
import { applyBasePromptUpdate } from './instruction-note'
import { isSafeModelId } from './live-switch'
import { rememberModelSelection } from './model-selection'
import { recordInPlaceModelSwitch } from './model-switch-record'
import { sessionCliControl } from './session-cli-control'
import { sendActionError } from './session-error'
import { getSession, restartWithSettings, writeInput } from './session-manager'
import { RestartFailedError } from './session-restart-error'
import type { SocketContext, SocketMessage } from './session-ws-context'
import { restartSubmissionCarry } from './session-ws-restart-submissions'
export async function handleSessionChangeEffort(
  ctx: SocketContext,
  msg: SocketMessage<'session:change-effort' | 'session:change-model'>,
): Promise<void> {
  if (!ctx.authenticatedSessionId) {
    ctx.sendError(ctx.ws, 'Not authenticated — send session:create first')
    return
  }
  const session = getSession(ctx.authenticatedSessionId)
  if (!session) {
    ctx.sendError(ctx.ws, 'Session not found')
    return
  }
  const isModel = msg.type === 'session:change-model'
  const value: unknown = msg.type === 'session:change-model' ? msg.model : msg.effort
  if (isModel && !isSafeModelId(value)) {
    sendActionError(ctx.ws, 'Unsupported model id')
    return
  }
  if (typeof value !== 'string') {
    sendActionError(ctx.ws, `Unsupported effort level: ${String(value).slice(0, 32)}`)
    return
  }
  if (msg.type === 'session:change-model' && typeof msg.basePrompt === 'string') {
    applyBasePromptUpdate(session, msg.basePrompt)
  }
  const sessionId = ctx.authenticatedSessionId
  const before = { model: session.model, effort: session.effort }
  // Success is reported only when a live command really reached the
  // CLI's stdin (INC-2026-0053): a lost write goes to the restart.
  const applySettings = async (outcome: SettingsOutcome): Promise<void> => {
    if (outcome.kind === 'refused') {
      sendActionError(ctx.ws, outcome.reason)
      return
    }
    if (outcome.kind === 'applied') {
      const conversationId = session.cliConversationId
      if (conversationId && session.effort && session.effort !== before.effort)
        rememberEffortSelection(conversationId, session.effort)
      if (session.model && session.model !== before.model) {
        if (conversationId) rememberModelSelection(conversationId, session.model)
        if (isModel) {
          await recordInPlaceModelSwitch(session, before.model ?? null, session.model)
        } else if (session.conversation) {
          noteSegmentModel(session.conversation, session.model)
        }
      }
      ctx.ws.send(
        JSON.stringify({
          type: 'session:model-changed',
          sessionId,
          model: session.model,
          effort: session.effort,
          // An in-place change does not restart: no console to clear.
          inPlace: true,
        }),
      )
      debugLog('Model or effort changed in place', { sessionId, model: session.model, effort: session.effort })
      return
    }
    // The client left while the driver decided: nobody waits for a restart.
    if (ctx.socketGone || ctx.ws.readyState !== WS.OPEN) return
    // A restart ends the CLI process: never in the middle of a turn.
    const work = session.agentInput?.liveWork?.() ?? sessionCliControl(session)?.liveWork()
    if (work === 'turn') {
      sendActionError(ctx.ws, 'The model and effort can change when this turn ends.')
      return
    }
    const reason = isModel ? 'model' : 'effort'
    const operation = ctx.beginStartup(isModel ? 'model_restart' : 'effort_restart')
    // The restart unbinds the chat until its new session exists: like an
    // engine switch, messages sent meanwhile (the effort picked right
    // after the model, a prompt) wait for it instead of failing fatally
    // with 'Not authenticated', which closed the socket and left the
    // restarted CLI behind with nobody attached.
    // A deferred restart can begin while another gate (an engine switch,
    // a wake) is open: messages wait for both, and each clears only
    // its own gate.
    let restarted!: () => void
    const restart = new Promise<void>((resolve) => (restarted = resolve))
    const previousGate = ctx.engineSwitch
    let previousOpen = !!previousGate
    void previousGate?.then(
      () => (previousOpen = false),
      () => (previousOpen = false),
    )
    const gate = previousGate ? Promise.all([previousGate.catch(() => {}), restart]) : restart
    ctx.engineSwitch = gate
    try {
      const oldSessionId = sessionId
      // Preserve the negotiated stream protocol across the PTY restart —
      // the same client is still on this WS, it just won't re-handshake.
      const preservedProto = session.streamProtocol ?? 0
      // Retire the leaving session's queue only once teardown actually begins:
      // queued items move to the restarted session; in-flight unconfirmed
      // items become uncertain instead of staying stuck in "Sending".
      const { settleCarried, failCarried } = restartSubmissionCarry(session, ctx.ws, oldSessionId)
      // Remove old session from WS map
      ctx.sessionWsMap.delete(oldSessionId)
      ctx.authenticatedSessionId = null
      const bindRestarted = (newSession: PtySession) => {
        newSession.streamProtocol = preservedProto
        ctx.authenticatedSessionId = newSession.id
        ctx.sessionWsMap.set(newSession.id, ctx.ws)
        ctx.authenticatedTokenId = session.tokenId
        if (!ctx.tokenWsMap.has(session.tokenId)) ctx.tokenWsMap.set(session.tokenId, new Set())
        ctx.tokenWsMap.get(session.tokenId)!.add(ctx.ws)
        ctx.ws.send(
          JSON.stringify({
            type: 'session:restarted',
            sessionId: newSession.id,
            mcpTaskOwner: newSession.mcpEndpoint?.id,
            effort: newSession.effort,
            model: newSession.model,
          }),
        )
        publishClaudePermissions(newSession)
        settleCarried(newSession)
      }
      let newSession: PtySession
      try {
        newSession = await restartWithSettings(
          oldSessionId,
          { model: outcome.model, effort: outcome.effort, reason },
          ctx.ws,
          ctx.authenticatedUser!,
          session.tokenId,
        )
      } catch (err) {
        const restored = err instanceof RestartFailedError ? err.restored : null
        if (!ctx.ownsStartup(operation)) {
          if (restored) ctx.releaseLateSession(restored, operation)
          return
        }
        const errMsg = err instanceof Error ? err.message : String(err)
        errorLog(`Failed to change ${reason}`, { error: errMsg })
        if (restored) {
          // Like a failed engine switch: the chat stays on what it had.
          bindRestarted(restored)
          sendActionError(
            ctx.ws,
            `Failed to change ${reason}: ${errMsg}. The chat continues with the previous ${reason}.`,
          )
        } else if (err instanceof RestartFailedError) {
          // Neither start ran: no session is left. Messages queued
          // behind the restart are refused without closing the socket,
          // and the session's end makes the client start it again.
          ctx.restartLost =
            `Failed to change ${reason}: ${errMsg}. The chat stopped and starts again when it reconnects; ` +
            'send the message again then.'
          failCarried(ctx.restartLost)
          sendActionError(ctx.ws, ctx.restartLost)
          ctx.ws.send(JSON.stringify({ type: 'session:exit', code: 1, sessionId: oldSessionId }))
        } else {
          // Refused before the old CLI was stopped: it is still the chat's.
          if (getSession(oldSessionId)) {
            ctx.authenticatedSessionId = oldSessionId
            ctx.sessionWsMap.set(oldSessionId, ctx.ws)
          }
          sendActionError(ctx.ws, `Failed to change ${reason}: ${errMsg}`)
        }
        return
      }
      if (!ctx.ownsStartup(operation)) {
        ctx.releaseLateSession(newSession, operation)
        return
      }
      newSession.streamProtocol = preservedProto

      ctx.authenticatedSessionId = newSession.id
      ctx.sessionWsMap.set(newSession.id, ctx.ws)
      ctx.authenticatedTokenId = session.tokenId
      if (!ctx.tokenWsMap.has(session.tokenId)) ctx.tokenWsMap.set(session.tokenId, new Set())
      ctx.tokenWsMap.get(session.tokenId)!.add(ctx.ws)

      ctx.ws.send(
        JSON.stringify({
          type: 'session:restarted',
          sessionId: newSession.id,
          mcpTaskOwner: newSession.mcpEndpoint?.id,
          effort: newSession.effort || outcome.effort,
          model: newSession.model || outcome.model,
        }),
      )

      publishClaudePermissions(newSession)
      settleCarried(newSession)
      debugLog(`Session restarted with new ${reason}`, {
        oldSessionId,
        newSessionId: newSession.id,
        model: outcome.model,
        effort: outcome.effort,
      })
    } catch (err) {
      if (!ctx.ownsStartup(operation)) return
      const errMsg = err instanceof Error ? err.message : String(err)
      errorLog(`Failed to change ${reason}`, { error: errMsg })
      sendActionError(ctx.ws, `Failed to change ${reason}: ${errMsg}`)
    } finally {
      if (ctx.startup === operation) ctx.startup = undefined
      if (ctx.engineSwitch === gate) ctx.engineSwitch = previousOpen ? previousGate : null
      restarted()
    }
  }
  const driver = engineDriver(engineOrLegacy(session.engine))
  const change = isModel ? { model: value } : { effort: value }
  if (
    deferSettings(
      session,
      driver,
      change,
      () =>
        !ctx.socketGone &&
        ctx.ws.readyState === WS.OPEN &&
        ctx.authenticatedSessionId === sessionId &&
        getSession(sessionId) === session,
      applySettings,
    )
  )
    return
  // A live change succeeds only if the CLI's stdin accepts it.
  const cause = isModel ? 'session:change-model' : 'session:change-effort'
  await applySettings(
    await driver.changeSettings(session, change, (text) =>
      bridgeWrite(sessionId, text, cause, (t) => writeInput(sessionId, t)),
    ),
  )
  return
}
