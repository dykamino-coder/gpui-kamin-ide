import { sessionClosing } from '../hooks/session-end'
import { debugLog } from '../logging'
import { interruptClaudeTurn } from './claude-turn'
import { replayConsole } from './console-replay'
import { interruptedTurn } from './restart-notice'
import { stopArrived } from './last-stop'
import { leaveWork } from './session-absence'
import { askAfterPreparation, cancelPreparation } from './submission-expansion'
import { cancelEndedSessionTasks } from './mcp-tasks'
import { returnSessionQueue, sessionCliControl } from './session-cli-control'
import { acknowledgeConversationIdentity } from './session-conversation-identity'
import { sendActionError } from './session-error'
import { sendToClient } from './session-io'
import { getSession, resizeTerminal, submitText, writeInput } from './session-manager'
import type { SocketContext, SocketMessage } from './session-ws-context'
import { handleSessionChangeEffort } from './session-ws-settings-handlers'
import { dismissSubmissionReceipt, lastOutcomes } from './submission-receipts'
import { noSubmissionQueue } from './submission-cut-in'
import { bindSelector, type PickAnswer, type Selector } from './typed-settings'
import type { PtySession } from '../types/pty'
export async function handleSessionEnd(ctx: SocketContext, msg: SocketMessage<'session:end'>): Promise<void> {
  ctx.cancelStartup('ended')
  const ending =
    ctx.authenticatedSessionId && ctx.sessionWsMap.get(ctx.authenticatedSessionId) === ctx.ws
      ? getSession(ctx.authenticatedSessionId)
      : undefined
  const done = ending ? sessionClosing(ending).done : Promise.resolve()
  if (ending && msg.leaving) {
    // The app closes: nobody is left to hand messages to, and a turn is cut, not finished.
    void leaveWork(ending, 'app_closed').catch((error) =>
      debugLog('closed app: the end of its chat was not recorded', { error: (error as Error).message }),
    )
  }
  // Состояние хода известно до передачи очереди, последняя запись — после остановки CLI.
  const record = ending && !msg.leaving ? interruptedTurn(ending, 'chat_closed') : undefined
  const transferable = ending && !msg.leaving ? (sessionCliControl(ending)?.handoff() ?? []) : []
  ctx.retireBinding(msg.leaving ? 'app_closed' : 'explicit_end')
  void done.then(() => {
    try {
      record?.()
    } catch (error) {
      debugLog('closed chat: the end of its turn was not recorded', { error: String(error) })
    }
    if (msg.handoff && ending)
      sendToClient(ctx.ws, {
        type: 'session:handoff',
        sessionId: ending.id,
        transferable,
      })
    else if (!ending) sendToClient(ctx.ws, { type: 'session:closed', sessionId: '', outcome: 'success' })
  })
  if (ending)
    void cancelEndedSessionTasks(ending).catch((error) =>
      debugLog('ended session task cancel failed', { error: (error as Error).message }),
    )
  return
}
export async function handleSessionInput(ctx: SocketContext, msg: SocketMessage<'session:input'>): Promise<void> {
  if (!ctx.authenticatedSessionId) {
    ctx.sendError(ctx.ws, 'Not authenticated — send session:create first')
    return
  }
  // Escape typed in this session's console: the CLI stops its turn
  // itself; what Bridge still holds goes back before the turn ends.
  if (msg.data === '\x1b') returnSessionQueue(getSession(ctx.authenticatedSessionId), true)
  writeInput(ctx.authenticatedSessionId, msg.data)
  return
}
export async function handleSessionInterrupt(
  ctx: SocketContext,
  msg: SocketMessage<'session:interrupt'>,
): Promise<void> {
  // User pressed Stop. Ctrl+C alone only ends the CLI's NEXT turn — the
  // upstream SSE it already requested keeps flushing until the CLI drops
  // the socket, so the streamed message "arrives to completion" first.
  // Abort the in-flight upstream request directly so the stream stops NOW,
  // then SIGINT the CLI to end the turn. Escape in the chat also takes
  // back the queue, first, so the turn's end cannot send it.
  if (!ctx.authenticatedSessionId) return
  const session = getSession(ctx.authenticatedSessionId)
  stopArrived(session, msg.stopId)
  const returned = msg.returnQueue ? returnSessionQueue(session, false) : []
  interruptClaudeTurn(ctx.authenticatedSessionId, getSession, writeInput, returned.length)
  return
}
export async function handleSessionSubmitText(
  ctx: SocketContext,
  msg: SocketMessage<'session:submitText'>,
): Promise<void> {
  if (!ctx.authenticatedSessionId) {
    ctx.sendError(ctx.ws, 'Not authenticated — send session:create first')
    return
  }
  const session = getSession(ctx.authenticatedSessionId)
  if (session) bindSelector(session, chatSelector(ctx, session))
  submitText(ctx.authenticatedSessionId, msg.data, msg.submissionId, msg.submissionContext)
  return
}
/** A pick typed in this chat goes the way of its selector (typed-settings.ts).
 *  The chat shows the first answer; a later refusal of a pick that waited for
 *  the turn's end is shown as the selector's is. */
function chatSelector(ctx: SocketContext, session: PtySession): Selector {
  return (pick, show) => {
    if (ctx.authenticatedSessionId !== session.id) return show({ refused: 'Not changed: this chat was restarted.' })
    let shown = false
    const answer = (result: PickAnswer) => {
      if (!shown) show(result)
      else if (typeof result === 'object') sendActionError(ctx.ws, result.refused)
      shown = true
    }
    const lost = (reason: string) => {
      if (!shown) answer({ refused: reason })
    }
    handleSessionChangeEffort(ctx, pick, answer).then(
      () => lost('Not changed: the client left this chat.'),
      (error: Error) => lost(`Not changed: ${error.message}`),
    )
  }
}
/** Clients of older builds still send it; a chat wakes when a message comes. */
export async function handleSessionWarm(): Promise<void> {}
export async function handleSessionConversationIdAck(
  ctx: SocketContext,
  msg: SocketMessage<'session:conversation-id-ack'>,
): Promise<void> {
  if (!ctx.authenticatedSessionId || msg.sessionId !== ctx.authenticatedSessionId) return
  const session = getSession(ctx.authenticatedSessionId)
  if (session) acknowledgeConversationIdentity(session, msg.conversationId, msg.revision)
  return
}
export async function handleSessionSubmissionAction(
  ctx: SocketContext,
  msg: SocketMessage<'session:submission-action'>,
): Promise<void> {
  if (typeof msg.id !== 'string') return
  const session = ctx.authenticatedSessionId ? getSession(ctx.authenticatedSessionId) : undefined
  if (session && msg.action === 'cancel' && cancelPreparation(session, msg.id)) return
  const ask = () => requestSubmissionAction(ctx, msg, session)
  if (!session || !askAfterPreparation(session, msg.id, ask)) ask()
}
function requestSubmissionAction(
  ctx: SocketContext,
  msg: SocketMessage<'session:submission-action'>,
  session: PtySession | undefined,
): void {
  // Every action is answered: it runs (the queue publishes the outcome) or it is refused with the reason.
  const control = session && sessionCliControl(session)
  const refused = control
    ? control.action(msg.id, msg.action, msg.dialogEpoch, ctx.ws)
    : session?.agentInput?.action
      ? session.agentInput.action(msg.id, msg.action)
      : noSubmissionQueue(session?.state ?? 'exited')
  if (msg.action === 'dismiss') {
    if (session) dismissSubmissionReceipt(session, msg.id)
  } else if (refused) {
    // Asked together with the send (Alt+M): what has gone already needs no push, and nothing was refused.
    const went = session && lastOutcomes(session).find(({ id }) => id === msg.id)
    if (msg.action === 'steer' && went && went.state !== 'queued' && !went.rejected) return
    sendToClient(ctx.ws, {
      type: 'session:submission',
      sessionId: session?.id ?? ctx.authenticatedSessionId ?? '',
      id: msg.id,
      actionRejected: true,
      warning: refused,
    })
  }
}
export async function handleSessionResize(ctx: SocketContext, msg: SocketMessage<'session:resize'>): Promise<void> {
  if (!ctx.authenticatedSessionId) return
  resizeTerminal(ctx.authenticatedSessionId, msg.cols, msg.rows)
  return
}
export async function handleSessionConsoleRequest(ctx: SocketContext): Promise<void> {
  // A page of this client appeared after the console was sent (console-replay.ts).
  if (!ctx.authenticatedSessionId || ctx.sessionWsMap.get(ctx.authenticatedSessionId) !== ctx.ws) return
  const session = getSession(ctx.authenticatedSessionId)
  if (session) replayConsole(session, 'asked')
}
export async function handleSessionDrawn(ctx: SocketContext, msg: SocketMessage<'session:drawn'>): Promise<void> {
  // The client's console has drawn output up to `total` (see attachOutputDebounce).
  if (!ctx.authenticatedSessionId || ctx.sessionWsMap.get(ctx.authenticatedSessionId) !== ctx.ws) return
  getSession(ctx.authenticatedSessionId)?.outputDebounce?.taken(msg.total)
  return
}
