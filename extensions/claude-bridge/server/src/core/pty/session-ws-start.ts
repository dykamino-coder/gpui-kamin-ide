// What starting a new chat and starting a stored one have in common.
import { workspacePermission } from '@kamin/bridge-contracts/permission-policy'
import type { PtySession, SessionConfig } from '../types/pty'
import { codexBinding } from './codex-bindings'
import { normalizeHostDeclaration } from './host-declaration'
import { INPUT_BUDGET } from './session-input-budget'
import type { SocketContext, SocketMessage } from './session-ws-context'
import { SESSION_PROTOCOLS } from './session-ws-policy'
import { thinkingDisplayChoice } from './session-ws-ready'

/** What the client says about itself and the chat, whichever way it opens it. */
export function clientLaunchConfig(
  msg: SocketMessage<'session:create'> | SocketMessage<'session:resume'>,
  bearerHash: string,
): SessionConfig {
  return {
    cwd: msg.cwd,
    workspacePermission: workspacePermission(msg.workspacePermission),
    cols: msg.cols,
    rows: msg.rows,
    effort: typeof msg.effort === 'string' && msg.effort.length <= 32 ? msg.effort : undefined,
    basePrompt: msg.basePrompt,
    ...thinkingDisplayChoice(msg.thinkingDisplay),
    transcriptMirrorDir: msg.transcriptMirrorDir,
    host: normalizeHostDeclaration(msg.host),
    bearerHash,
    hookSyncFailed: msg.hookSyncFailed === true,
    codexHookProtocol: msg.codexHookProtocol === 1 ? 1 : undefined,
    protocolVersion: msg.protocolVersion ?? 0,
    history: msg.history,
    carryRegistrations: Array.isArray(msg.externalTools) ? { registeredTools: msg.externalTools } : undefined,
  }
}

/** The socket now speaks for the session. */
export function bindStartedSession(
  ctx: SocketContext,
  session: PtySession,
  { userName, tokenId }: { userName: string; tokenId: string },
): void {
  ctx.authenticatedSessionId = session.id
  ctx.authenticatedUser = userName
  ctx.authenticatedTokenId = tokenId
  ctx.sessionWsMap.set(session.id, ctx.ws)
  // Tree broadcasts go to every socket of the token.
  const sockets = ctx.tokenWsMap.get(tokenId) ?? new Set()
  ctx.tokenWsMap.set(tokenId, sockets.add(ctx.ws))
}

/** What the client learns of a session that has just started. */
export const startedSession = (session: PtySession) => ({
  ...SESSION_PROTOCOLS,
  inputBytes: INPUT_BUDGET.bytes,
  sessionId: session.id,
  mcpTaskOwner: session.mcpEndpoint?.id,
  codexCollaboration: codexBinding(session)?.agent.collaboration,
  effort: session.effort,
  model: session.model,
  settingsDir: session.settingsDir,
  engine: session.engine ?? 'claude',
})
