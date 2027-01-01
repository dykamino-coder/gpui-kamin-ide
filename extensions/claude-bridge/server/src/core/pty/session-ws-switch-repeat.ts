// A pick of an engine the client sends again: the answer to the first went away
// with its socket. A pick that moved the chat moves it once.
import { switchConversationIdentity } from './session-conversation-identity'
import { getSession } from './session-manager'
import { sendFrameNow } from './session-wire'
import type { SocketContext } from './session-ws-context'
import { runtimeCounter } from '../utils/runtime-counters'
import { addLatest } from '@kamin/bridge-contracts/keep-latest'

/** A client repeats a pick at its next connection, not hours later. */
const REMEMBERED = 500
const picks = new Set<string>()
runtimeCounter('enginePicks', () => picks.size)

const keyOf = (tokenId: string, requestId: unknown): string | undefined =>
  typeof requestId === 'string' && requestId.length > 0 && requestId.length <= 64
    ? `${tokenId}\0${requestId}`
    : undefined

export function pickedBefore(tokenId: string, requestId: unknown): boolean {
  const key = keyOf(tokenId, requestId)
  return key !== undefined && picks.has(key)
}

export function notePick(tokenId: string, requestId: unknown): void {
  const key = keyOf(tokenId, requestId)
  if (key === undefined) return
  addLatest(picks, key, REMEMBERED)
}

/** Done already: the client learns the chat as it is now. */
export async function answerRepeatedPick(ctx: SocketContext, refuse: (error: string) => void): Promise<void> {
  if (ctx.asleep) {
    // Its session says the engine as it starts.
    if (!(await ctx.wake())) refuse(ctx.startLost ?? 'The chat could not wake. Retry opening the chat.')
    return
  }
  const session = ctx.startGate ? undefined : getSession(ctx.authenticatedSessionId!)
  if (!session) return refuse('The chat is starting; it has already moved')
  sendFrameNow(ctx.ws, {
    type: 'session:restarted',
    sessionId: session.id,
    ...switchConversationIdentity(session),
    mcpTaskOwner: session.mcpEndpoint?.id,
    effort: session.effort,
    model: session.model,
    engine: session.engine ?? 'claude',
    historyKept: true,
  })
}
