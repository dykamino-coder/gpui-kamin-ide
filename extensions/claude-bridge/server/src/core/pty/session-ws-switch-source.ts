// Which chat a pick of another engine moves, whatever its own engine does now:
// it runs, it sleeps, or it is still being started or woken. A start is stopped
// for the pick: an engine that cannot start may take half a minute to say so.
import type { PtySession } from '../types/pty'
import type { SwitchRequest } from './engine-switch'
import type { EngineSwitchResult } from './engine-switch-run'
import { getSession, switchSessionEngine } from './session-manager'
import { lockConversation } from './session-resume-lock'
import { continuation, type SleepingChat } from './session-wake'
import { leaveAsleep } from './session-ws-asleep-opening'
import type { SocketContext, SocketStartup } from './session-ws-context'
import { switchSleepingChat } from './switch-sleeping-source'

export interface PickedChat {
  chat: Pick<SleepingChat, 'id' | 'tokenId' | 'engine' | 'launchConfig'>
  /** The chat's engine runs and takes messages. */
  session?: PtySession
  /** The wake or the first start under way. */
  starting?: Promise<unknown>
}

export function pickedChat(ctx: SocketContext): PickedChat | undefined {
  const starting = ctx.startGate ?? undefined
  // A start that has bound its session still waits for the CLI: no message has reached it.
  const chat = (starting && ctx.opening?.chat) ?? ctx.asleep?.session
  if (chat) return { chat, starting }
  const id = ctx.authenticatedSessionId
  const session = ctx.authenticatedUser && id ? getSession(id) : undefined
  return session && { chat: session, session }
}

/** The chat rests: a start of its own engine that was under way is over. */
export async function stopStart(ctx: SocketContext, { starting }: PickedChat): Promise<SocketStartup> {
  const { opening, startup } = ctx
  const operation = ctx.beginStartup('engine_switch') // stops the start
  if (!starting) return operation
  await starting.catch(() => {})
  await startup?.stopping
  if (opening && !ctx.asleep && ctx.ownsStartup(operation)) leaveAsleep(ctx, opening.chat, opening.userName)
  return operation
}

/** Null: the chat is on that engine already, and this client has joined it there. */
export async function moveToEngine(
  ctx: SocketContext,
  { signal }: SocketStartup,
  request: SwitchRequest,
): Promise<{ result: EngineSwitchResult; from?: PtySession } | null> {
  const { target, ws, userName, tokenId, shownTurn, keepHistory } = request
  const chat = ctx.asleep?.session ?? getSession(ctx.authenticatedSessionId!)!
  // Another client that opens or wakes the chat waits for the outcome.
  const release = await lockConversation(ctx.resumeLocks, tokenId, chat, signal)
  try {
    // Another client may run the chat: it is moved from there.
    const elsewhere = ctx.asleep && continuation(ctx.asleep.session)
    if (elsewhere) ctx.join(elsewhere)
    if (ctx.asleep) {
      const { session, done, pendingEnd } = ctx.asleep
      await done
      const result = await switchSleepingChat(session, pendingEnd, request)
      if (result) return { result }
    } else {
      const from = getSession(ctx.authenticatedSessionId!)!
      if (elsewhere?.engine === target.engine) return null
      const result = await switchSessionEngine(from.id, target, ws, userName, tokenId, shownTurn, keepHistory)
      return { result, from }
    }
  } finally {
    release()
  }
  if (!(await ctx.wake())) throw new Error(ctx.startLost ?? 'The chat could not wake')
  return null
}
