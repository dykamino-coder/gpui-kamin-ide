import { EngineDisabledError } from '../engine/engine-enablement'
import type { PtySession, SessionConfig } from '../types/pty'
import { sendActionError } from './session-error'
import { sendToClient } from './session-io'
import { createSession } from './session-manager'
import type { SessionPlacement } from './session-opening'
import { leaveAsleep, unstartedChat } from './session-ws-asleep-opening'
import type { SocketContext, SocketMessage, SocketStartup } from './session-ws-context'
import { configPendingOpening } from './session-ws-opening'
import { startupStep } from './session-startup'
import { errorText } from '@kamin/bridge-contracts/error-text'

/** A chat shown at once, its engine starting behind it. Null: the engine may
 *  not start, and the chat is left asleep, to be read and to leave that engine. */
export async function createOpeningSession(
  ctx: SocketContext,
  msg: SocketMessage<'session:resume'>,
  sessionConfig: SessionConfig,
  requestedId: string,
  resolved: { userName: string; tokenId: string },
  operation: SocketStartup,
) {
  let openGate: (() => void) | undefined
  const configReady = msg.configPending === true ? ctx.configMailbox.next() : undefined
  const opening = configReady
    ? configPendingOpening({
        ws: ctx.ws,
        tokenId: resolved.tokenId,
        requestedId,
        config: sessionConfig,
        configReady: () => configReady,
        onPlaced: (placement) => {
          if (!ctx.ownsStartup(operation)) return
          ctx.cliPending = placement.sessionId
          ctx.startLost = null
          const gate = new Promise<void>((resolve) => (openGate = resolve))
          const chat = shownChat(placement)
          ctx.opening = { chat, userName: resolved.userName, gate }
          ctx.engineSwitch = gate
          // Its history is on the screen: older pages do not wait for the engine.
          ctx.openingTranscript = chat.transcript
          ctx.openingAgent.begin(placement, (frame) => ctx.engineSwitch === gate && sendToClient(ctx.ws, frame))
          void gate.then(() => {
            ctx.openingAgent.stop()
            if (ctx.openingTranscript === chat.transcript) ctx.openingTranscript = undefined
            if (ctx.opening?.chat === chat) ctx.opening = null
            if (ctx.engineSwitch === gate) ctx.engineSwitch = null
            if (ctx.cliPending === placement.sessionId) ctx.cliPending = null
          })
        },
      })
    : undefined
  /** The chat as it is shown now, for what comes instead of this start. */
  const shownChat = (placement: SessionPlacement) => {
    // The start goes on writing its own choices into its config.
    const config = { ...sessionConfig }
    return unstartedChat({
      tokenId: resolved.tokenId,
      placement,
      config,
      nativeId: config.resumeConversationId,
      settings: config,
      async ready() {
        await opening!.ready()
        const { hookSyncFailed, codexHookProtocol, history } = sessionConfig
        Object.assign(config, { hookSyncFailed, codexHookProtocol, history })
      },
      transcript: {
        reader: () => opening?.reader(),
        root: placement.settingsDir,
        aliases: [requestedId, placement.conversationId].filter((id) => id !== undefined),
      },
    })
  }
  let session: PtySession
  try {
    session = await startupStep(
      operation.signal,
      'Resuming session',
      () => createSession(ctx.ws, resolved.userName, resolved.tokenId, sessionConfig, operation.signal, opening),
      (late) => ctx.releaseLateSession(late, operation),
    )
  } catch (error) {
    const shown = ctx.ownsStartup(operation) ? ctx.opening?.chat : undefined
    const rests = shown && error instanceof EngineDisabledError
    if (rests) opening?.rest()
    // The person reads the chat before the reason it did not start.
    else if (shown) await startupStep(operation.signal, 'Showing history', () => opening!.shown()).catch(() => {})
    // Another engine's pick stopped this start: what waited for it waits on, for that engine.
    if (operation.destroyReason === 'engine_switch') {
      openGate?.()
      throw error
    }
    if (!rests) opening?.stop()
    if (rests) {
      leaveAsleep(ctx, shown, resolved.userName)
      // A message that waits comes back with the reason.
      if (!ctx.heldForStart.size) sendActionError(ctx.ws, error.message)
    } else if (openGate) {
      // What waited for this start is answered, not left hanging.
      ctx.startLost = `The chat could not start: ${errorText(error)}`
      ctx.returnHeldForStart(ctx.startLost)
    }
    if (openGate) {
      ctx.heldForStart.clear()
      openGate()
    }
    // What waited is now for a sleeping chat, and gets the answer of its wake.
    if (rests) return null
    throw error
  }

  return { session, openGate, opening }
}
