// A chat opened only to be read (`startAsleep`): its history is shown as any
// opening shows it, and the chat is left asleep, in the state idle hibernation
// leaves it in. No session and no engine exist until the first act in it, which
// wakes it the way it wakes any sleeping chat (session-ws.ts).
import { randomUUID } from 'node:crypto'
import { engineEnabled, EngineDisabledError } from '../engine/engine-enablement'
import type { SessionConfig } from '../types/pty'
import { sendToClient } from './session-io'
import { placeConversation, sessionPlacement } from './session-placement'
import { sendAgentPreferences } from './session-ws-agent'
import type { SocketContext, SocketMessage, SocketStartup } from './session-ws-context'
import { configPendingOpening } from './session-ws-opening'

export async function openAsleep(
  ctx: SocketContext,
  msg: SocketMessage<'session:resume'>,
  config: SessionConfig,
  requestedId: string,
  resolved: { userName: string; tokenId: string },
  operation: SocketStartup,
): Promise<void> {
  const sessionId = randomUUID()
  const placed = await placeConversation(resolved.tokenId, sessionId, config, operation.signal)
  if (!ctx.ownsStartup(operation)) return
  if (!engineEnabled(placed.engine)) throw new EngineDisabledError(placed.engine)
  const { manifest, current } = placed
  const placement = sessionPlacement(sessionId, placed)
  const aliases = [requestedId, placed.resumeId, manifest?.id].filter((id) => id !== undefined)
  const opening = configPendingOpening({
    ws: ctx.ws,
    requestedId,
    config,
    asleep: true,
    configReady: msg.configPending === true ? () => ctx.configMailbox.next() : undefined,
  })
  ctx.authenticatedUser = resolved.userName
  ctx.authenticatedTokenId = resolved.tokenId
  // Before session:created goes out: the client may answer it with a message at once.
  ctx.fallAsleep(
    {
      id: sessionId,
      tokenId: resolved.tokenId,
      cliConversationId: manifest ? (current?.nativeId ?? null) : (placed.resumeId ?? null),
      settingsDir: placed.settingsDir,
      engine: placed.engine,
      effort: config.effort ?? null,
      model: config.model ?? null,
      streamProtocol: config.protocolVersion,
      host: config.host,
      bearerHash: config.bearerHash,
      conversation: manifest ? { id: manifest.id, dir: manifest.dir } : undefined,
      launchConfig: config,
      registeredTools: config.carryRegistrations?.registeredTools ?? [],
      registeredResources: [],
      registeredResourceTemplates: [],
      registeredPrompts: [],
      unstarted: () => opening.ready(),
      transcript: { reader: () => opening.reader(), root: placement.settingsDir, aliases },
    },
    () => opening.placed(placement),
  )
  ctx.openingAgent.begin(placement, (frame) => sendToClient(ctx.ws, frame))
  void sendAgentPreferences(ctx.ws, resolved.tokenId)
  ctx.broadcastTree(resolved.tokenId)
}
