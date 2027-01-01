import { sendFrameNow } from './session-wire'
import { codexRuntime } from '../codex/codex-runtime'
import { mainAgentRefusal } from '../engine/engine-auth'
import { engineOrLegacy, isAgentEngineId } from '../engine/engines'
import { errorLog } from '../logging'
import type { PtySession } from '../types/pty'
import { applyBasePromptUpdate } from './instruction-note'
import { isSafeModelId } from './live-switch'
import { codexBinding } from './codex-bindings'
import type { EngineSwitchResult } from './engine-switch-run'
import { switchConversationIdentity } from './session-conversation-identity'
import { sendToClient } from './session-io'
import { submitText } from './session-manager'
import { sendAgentPreferences } from './session-ws-agent'
import type { SocketContext, SocketMessage } from './session-ws-context'
import { publishAttachedState } from './session-ws-ready'
import { bindStartedSession } from './session-ws-start'
import { answerRepeatedPick, notePick, pickedBefore } from './session-ws-switch-repeat'
import { type PickedChat, moveToEngine, pickedChat, stopStart } from './session-ws-switch-source'
import { publishSubmission, registerSubmission, submissionContext } from './submission-receipts'
import { errorText } from '@kamin/bridge-contracts/error-text'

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
  let refused: string | undefined
  const refuse = (error: string) => {
    refused = error
    sendToClient(ctx.ws, { type: 'session:engine-switch-failed', error })
  }
  const picked = pickedChat(ctx)
  if (!picked) {
    refuse(
      ctx.authenticatedSessionId
        ? 'The chat has no running session on the server'
        : 'The chat is not connected to the server yet',
    )
    return
  }
  if (pickedBefore(picked.chat.tokenId, msg.requestId)) return answerRepeatedPick(ctx, refuse)
  const model = typeof msg.model === 'string' && msg.model ? msg.model : null
  if (!isAgentEngineId(msg.engine) || (model !== null && !isSafeModelId(model))) {
    refuse('Unsupported engine or model')
    return
  }
  const { engine } = msg
  if (engineOrLegacy(picked.chat.engine) === engine) {
    refuse('This chat already runs on that engine')
    return
  }
  if (typeof msg.basePrompt === 'string') noteBasePrompt(picked, msg.basePrompt)
  // The gate goes up before the first await: a prompt sent meanwhile
  // waits for the joining engine instead of reaching the leaving one,
  // and a second switch waits, then finds the chat already moved.
  let switched!: (outcome: { refused?: string }) => void
  const switchGate = new Promise<{ refused?: string }>((resolve) => (switched = resolve))
  ctx.engineSwitch = switchGate
  let operation: ReturnType<typeof ctx.beginStartup> | undefined
  try {
    const refusal = await mainAgentRefusal(engine, { runtime: codexRuntime() })
    if (refusal) {
      refuse(refusal)
      return
    }
    // The chat ended or moved during that check, when there was no start for its end to stop.
    const leaving = pickedChat(ctx)
    if (!leaving || (leaving.chat.id !== picked.chat.id && !picked.starting)) {
      refuse(SWITCH_SUPERSEDED)
      return
    }
    operation = await stopStart(ctx, leaving)
    if (!ctx.ownsStartup(operation)) {
      refuse(SWITCH_SUPERSEDED)
      return
    }
    const userName = ctx.authenticatedUser!
    const { tokenId } = leaving.chat
    // Keep the source authenticated while preparation uses its MCP
    // executor. Transfer ownership only after the target has committed.
    const moved = await moveToEngine(ctx, operation, {
      target: { engine, model },
      ws: ctx.ws,
      userName,
      tokenId,
      shownTurn: msg.shownTurn,
      keepHistory: msg.keepHistory === true,
    })
    notePick(tokenId, msg.requestId)
    // Another client had moved it: this one has joined the chat there.
    if (!moved) return
    const { session: next } = moved.result
    if (!ctx.ownsStartup(operation)) {
      ctx.releaseLateSession(next, operation)
      refuse(SWITCH_SUPERSEDED)
      return
    }
    if (moved.from) ctx.sessionWsMap.delete(moved.from.id)
    ctx.leaveSleep()
    bindStartedSession(ctx, next, { userName, tokenId })
    publishSwitched(ctx, moved.result, model, moved.from)
    void sendAgentPreferences(ctx.ws, tokenId)
  } catch (err) {
    // Superseded (the chat ended meanwhile): its new owner is not ours to touch.
    if (operation && !ctx.ownsStartup(operation)) {
      refuse(SWITCH_SUPERSEDED)
      return
    }
    const errMsg = errorText(err)
    errorLog('Failed to switch engine', { error: errMsg })
    // The switch commits only once the joining engine runs: on a
    // failure the chat is what it was, on its engine or asleep.
    refuse(`Failed to switch engine: ${errMsg}`)
    ctx.showAsleep()
  } finally {
    operation?.dispose()
    if (operation && ctx.startup === operation) ctx.startup = undefined
    // Only this switch's own gate: a restart that began meanwhile keeps its.
    if (ctx.engineSwitch === switchGate) ctx.engineSwitch = ctx.startGate
    switched({ refused })
  }
}

function noteBasePrompt({ chat, session }: PickedChat, basePrompt: string): void {
  if (session) applyBasePromptUpdate(session, basePrompt)
  else chat.launchConfig = { ...(chat.launchConfig ?? {}), basePrompt }
}

/** The client learns the chat's next session, then gets back or sends on what waited in the leaving one. */
function publishSwitched(
  ctx: SocketContext,
  { session: next, timings, contextBytes, carried, engineNotice, historyKept }: EngineSwitchResult,
  model: string | null,
  from: PtySession | undefined,
): void {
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
    ...(from ? {} : { hibernation: 'awake' as const }),
  })
  publishAttachedState(next)
  next.agentInput?.replay?.()
  if (!from) return
  // The leaving CLI's queue, after the client knows the new session
  // and before the gate lets later prompts through (their order).
  for (const item of [...carried.returned, ...carried.moved])
    registerSubmission(next, item.id, item.text, submissionContext(from, item.id))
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
}
