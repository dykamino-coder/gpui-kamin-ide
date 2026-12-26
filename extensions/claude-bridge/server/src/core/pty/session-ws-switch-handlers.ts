import { sendFrameNow } from './session-wire'
import { codexRuntime } from '../codex/codex-runtime'
import { mainAgentRefusal } from '../engine/engine-auth'
import { isAgentEngineId } from '../engine/engines'
import { errorLog } from '../logging'
import { applyBasePromptUpdate } from './instruction-note'
import { isSafeModelId } from './live-switch'
import { codexBinding } from './codex-bindings'
import { switchConversationIdentity } from './session-conversation-identity'
import { sendToClient } from './session-io'
import { getSession, submitText, switchSessionEngine } from './session-manager'
import { sendAgentPreferences } from './session-ws-agent'
import type { SocketContext, SocketMessage } from './session-ws-context'
import { publishAttachedState } from './session-ws-ready'
import { publishSubmission, registerSubmission, submissionContext } from './submission-receipts'

/** An engine switch the chat's end (or another start) overtook. */
const SWITCH_SUPERSEDED = 'The agent switch was stopped: the chat ended or restarted meanwhile'
/** A queued message the leaving CLI had taken but not confirmed when the chat
 *  moved to the other engine: it is not sent on, the user decides. */
const SWITCH_RETURNED_WARNING =
  'The chat moved to the other engine before this queued message was confirmed, so it was not sent on. ' +
  'Check the chat before you send it again.'

export async function handleSessionSwitchEngine(
  ctx: SocketContext,
  msg: SocketMessage<'session:switch-engine'>,
): Promise<void> {
  // Every switch that does not commit answers so, from the first check on: the client undoes its
  // request and names the reason instead of waiting for a reply that never comes.
  const refuse = (error: string) => sendToClient(ctx.ws, { type: 'session:engine-switch-failed', error })
  if (!ctx.authenticatedSessionId || !ctx.authenticatedUser) {
    refuse('The chat is not connected to the server yet')
    return
  }
  const session = getSession(ctx.authenticatedSessionId)
  if (!session) {
    refuse('The chat has no running session on the server')
    return
  }
  const model = typeof msg.model === 'string' && msg.model ? msg.model : null
  if (!isAgentEngineId(msg.engine) || (model !== null && !isSafeModelId(model))) {
    refuse('Unsupported engine or model')
    return
  }
  if ((session.engine ?? 'claude') === msg.engine) {
    refuse('This chat already runs on that engine')
    return
  }
  if (typeof msg.basePrompt === 'string') {
    applyBasePromptUpdate(session, msg.basePrompt)
  }
  // The gate goes up before the first await: a prompt sent meanwhile
  // waits for the joining engine instead of reaching the leaving one,
  // and a second switch waits, then finds the chat already moved.
  let switched!: () => void
  const switchGate = new Promise<void>((resolve) => (switched = resolve))
  ctx.engineSwitch = switchGate
  const oldSessionId = ctx.authenticatedSessionId
  let operation: ReturnType<typeof ctx.beginStartup> | undefined
  try {
    const refusal = await mainAgentRefusal(msg.engine, { runtime: codexRuntime() })
    if (refusal) {
      refuse(refusal)
      return
    }
    // The chat ended or moved during that check, when there was no start for its end to stop.
    if (ctx.authenticatedSessionId !== oldSessionId) {
      refuse(SWITCH_SUPERSEDED)
      return
    }
    operation = ctx.beginStartup('engine_switch')
    // Keep the source authenticated while preparation uses its MCP
    // executor. Transfer ownership only after the target has committed.
    const {
      session: next,
      timings,
      contextBytes,
      carried,
      engineNotice,
      historyKept,
    } = await switchSessionEngine(
      oldSessionId,
      { engine: msg.engine, model },
      ctx.ws,
      ctx.authenticatedUser,
      session.tokenId,
      msg.shownTurn,
      msg.keepHistory === true,
    )
    if (!ctx.ownsStartup(operation)) {
      ctx.releaseLateSession(next, operation)
      refuse(SWITCH_SUPERSEDED)
      return
    }
    ctx.sessionWsMap.delete(oldSessionId)
    ctx.authenticatedSessionId = next.id
    ctx.sessionWsMap.set(next.id, ctx.ws)
    sendFrameNow(ctx.ws, {
      type: 'session:restarted',
      sessionId: next.id,
      // A disconnect can lose the separate announcement sent for older clients.
      ...switchConversationIdentity(next),
      mcpTaskOwner: next.mcpEndpoint?.id,
      codexCollaboration: codexBinding(next)?.agent.collaboration,
      effort: next.effort,
      model: next.model || model,
      engine: next.engine ?? 'claude',
      engineSwitch: { ...timings, contextBytes },
      ...(engineNotice ? { engineNotice } : {}),
      ...(historyKept ? { historyKept: true as const } : {}),
    })
    // A turn the leaving engine was in ended with it, and its last word on that was held back.
    sendToClient(ctx.ws, {
      type: 'session:activity',
      sessionId: next.id,
      hookDriven: true,
      rawTitle: '',
      isWorking: false,
      waiting: false,
    })
    publishAttachedState(next)
    next.agentInput?.replay?.()
    // The leaving CLI's queue, after the client knows the new session
    // and before the gate lets later prompts through (their order).
    for (const item of [...carried.returned, ...carried.moved])
      registerSubmission(next, item.id, item.text, submissionContext(session, item.id))
    for (const item of carried.returned)
      publishSubmission(next, {
        type: 'session:submission',
        sessionId: next.id,
        id: item.id,
        text: item.text,
        state: 'cancelled',
        rejected: true,
        cancelable: false,
        warning: SWITCH_RETURNED_WARNING,
        createdAt: item.createdAt,
      })
    for (const item of carried.moved) submitText(next.id, item.text, item.id)
    void sendAgentPreferences(ctx.ws, session.tokenId)
  } catch (err) {
    // Superseded (the chat ended meanwhile): its new owner is not ours to touch.
    if (operation && !ctx.ownsStartup(operation)) {
      refuse(SWITCH_SUPERSEDED)
      return
    }
    const errMsg = err instanceof Error ? err.message : String(err)
    errorLog('Failed to switch engine', { error: errMsg })
    // The switch commits only once the joining engine runs: on a
    // failure the leaving one is still there and the tab stays on it.
    if (getSession(oldSessionId)) {
      ctx.authenticatedSessionId = oldSessionId
      ctx.sessionWsMap.set(oldSessionId, ctx.ws)
    }
    refuse(`Failed to switch engine: ${errMsg}`)
  } finally {
    if (operation && ctx.startup === operation) ctx.startup = undefined
    // Only this switch's own gate: a restart that began meanwhile keeps its.
    if (ctx.engineSwitch === switchGate) ctx.engineSwitch = null
    switched()
  }
  return
}
