import { acceptCommandReport, clearCompletedCommands, commandOutput, commandSnapshot, stopCommand } from './commands'
import { sendToClient } from './session-io'
import { getSession } from './session-manager'
import { handleAgentWsMessage } from './session-ws-agent'
import type { SocketContext, SocketMessage } from './session-ws-context'
export async function handleAgentSetDefaultEngine(
  ctx: SocketContext,
  msg: SocketMessage<'agent:set-default-engine' | 'codex:models' | 'engine:models'>,
): Promise<void> {
  await handleAgentWsMessage(ctx.ws, msg, ctx.authenticatedTokenId)
  return
}
export async function handleCommandsClear(
  ctx: SocketContext,
  msg: SocketMessage<'commands:clear' | 'commands:list' | 'commands:report' | 'commands:stop' | 'commands:output'>,
): Promise<void> {
  if (!ctx.authenticatedSessionId || ctx.sessionWsMap.get(ctx.authenticatedSessionId) !== ctx.ws) return
  const session = getSession(ctx.authenticatedSessionId)
  if (!session) return
  if (msg.type === 'commands:clear') await clearCompletedCommands(session)
  if (msg.type === 'commands:report') await acceptCommandReport(session, msg.report)
  if (msg.type === 'commands:stop' && typeof msg.id === 'string') await stopCommand(session, msg.id)
  if (msg.type === 'commands:output') {
    if (typeof msg.id === 'string')
      sendToClient(ctx.ws, { type: 'commands:output', id: msg.id, output: await commandOutput(session, msg.id) })
    return
  }
  sendToClient(ctx.ws, { type: 'commands:snapshot', snapshot: await commandSnapshot(session) })
  return
}
