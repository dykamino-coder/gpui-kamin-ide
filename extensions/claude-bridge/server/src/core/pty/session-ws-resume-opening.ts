import type { PtySession, SessionConfig } from '../types/pty'
import { sendToClient } from './session-io'
import { createSession } from './session-manager'
import type { SocketContext, SocketMessage } from './session-ws-context'
import { configPendingOpening } from './session-ws-opening'

import type { SocketStartup } from './session-ws-context'
import { startupStep } from './session-startup'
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
        requestedId,
        config: sessionConfig,
        configReady: () => configReady,
        onPlaced: (placement) => {
          if (!ctx.ownsStartup(operation)) return
          ctx.cliPending = placement.sessionId
          ctx.startLost = null
          const gate = new Promise<void>((resolve) => (openGate = resolve))
          ctx.engineSwitch = gate
          // Its history is on the screen: older pages do not wait for the engine.
          const transcript = {
            reader: () => opening?.reader(),
            root: placement.settingsDir,
            aliases: [requestedId, placement.conversationId].filter((id) => id !== undefined),
          }
          ctx.openingTranscript = transcript
          ctx.openingAgent.begin(placement, (frame) => ctx.engineSwitch === gate && sendToClient(ctx.ws, frame))
          void gate.then(() => {
            ctx.openingAgent.stop()
            if (ctx.openingTranscript === transcript) ctx.openingTranscript = undefined
            if (ctx.engineSwitch === gate) ctx.engineSwitch = null
            if (ctx.cliPending === placement.sessionId) ctx.cliPending = null
          })
        },
      })
    : undefined
  let session: PtySession
  try {
    session = await startupStep(
      operation.signal,
      'Resuming session',
      () => createSession(ctx.ws, resolved.userName, resolved.tokenId, sessionConfig, operation.signal, opening),
      (late) => ctx.releaseLateSession(late, operation),
    )
  } catch (error) {
    opening?.stop()
    if (openGate) {
      // What waited for this start is answered, not left hanging.
      ctx.startLost = `The chat could not start: ${error instanceof Error ? error.message : String(error)}`
      ctx.returnHeldForStart(ctx.startLost)
      ctx.heldForStart.clear()
      openGate()
    }
    throw error
  }

  return { session, openGate, opening }
}
