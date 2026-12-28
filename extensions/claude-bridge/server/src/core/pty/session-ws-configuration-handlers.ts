import { workspacePermission } from '@kamin/bridge-contracts/permission-policy'
import { debugLog, warnLog } from '../logging'
import { deletionFailure } from './deletion-error'
import { applyBasePromptUpdate } from './instruction-note'
import { replaceRegisteredTools } from './mcp-tool-notify'
import { noteServerStarts } from './mcp-start-report'
import { settlePlanApproval } from './plan-approval'
import { codexBinding, saveCodexChoice, choiceUnavailable } from './codex-bindings'
import { sendActionError } from './session-error'
import { sendToClient } from './session-io'
import { deleteSessionByConversationId, getSession } from './session-manager'
import type { SocketContext, SocketMessage } from './session-ws-context'
export async function handleSessionWorkspacePermission(
  ctx: SocketContext,
  msg: SocketMessage<'session:workspace-permission'>,
): Promise<void> {
  const session = ctx.authenticatedSessionId && getSession(ctx.authenticatedSessionId)
  const mode = workspacePermission(msg.mode)
  if (!session || session.id !== msg.sessionId || !mode) return
  if (session.launchConfig) session.launchConfig.workspacePermission = mode
  session.agentInput?.setWorkspacePermission?.(mode)
  return
}
export async function handleSessionCodexCollaboration(
  ctx: SocketContext,
  msg: SocketMessage<'session:codex-collaboration'>,
): Promise<void> {
  const session = ctx.authenticatedSessionId && getSession(ctx.authenticatedSessionId)
  if (!session || session.id !== msg.sessionId) return
  const binding = codexBinding(session)
  if (!binding) return
  // A mode picked while a plan waits approves it with that mode, as
  // for every engine (plan-approval.ts); the approval switches it.
  if (msg.mode === 'default' && settlePlanApproval(session, { action: 'accept', content: { mode: msg.mode } })) return
  const mode = msg.mode
  const selected =
    mode === 'default' || mode === 'plan'
      ? saveCodexChoice(session, { collaborationMode: mode }, () => binding.agent.chooseCollaboration(mode))
      : 'unsupported'
  if (selected !== true)
    binding.appendSystem(
      selected === false ? choiceUnavailable : 'This ChatGPT server does not offer this mode.',
      'warning',
    )
  sendToClient(ctx.ws, {
    type: 'session:codex-collaboration',
    sessionId: session.id,
    codexCollaboration: binding.agent.collaboration,
  })
  return
}
export async function handleSessionUpdateBasePrompt(
  ctx: SocketContext,
  msg: SocketMessage<'session:update-base-prompt'>,
): Promise<void> {
  if (!ctx.authenticatedSessionId) return
  const session = getSession(ctx.authenticatedSessionId)
  if (session && typeof msg.basePrompt === 'string') applyBasePromptUpdate(session, msg.basePrompt)
  return
}
export async function handleSessionDeleteData(
  ctx: SocketContext,
  msg: SocketMessage<'session:delete-data'>,
): Promise<void> {
  if (!ctx.authenticatedUser || !ctx.authenticatedTokenId) {
    warnLog('Session data deletion refused: unauthenticated connection')
    sendActionError(ctx.ws, 'Authentication required to delete session data')
    return
  }
  const convId = msg.conversationId
  if (convId) {
    // The client learns the outcome: a failed deletion keeps the data
    // and the chat (session:delete-result).
    try {
      const result = await deleteSessionByConversationId(convId, ctx.authenticatedUser, ctx.authenticatedTokenId)
      debugLog('Session data deleted', { conversationId: convId })
      const partial = result?.skipped ? { skipped: result.skipped } : {}
      sendToClient(ctx.ws, { type: 'session:delete-result', conversationId: convId, ok: true, ...partial })
    } catch (err) {
      // Server faults reach the client without their paths (deletion-error.ts).
      const { error, code } = deletionFailure(err)
      warnLog('Failed to delete session data', { conversationId: convId, code, error: String(err) })
      sendToClient(ctx.ws, { type: 'session:delete-result', conversationId: convId, ok: false, error, code })
    }
  }
  return
}
export async function handleMcpRegisterExternalTools(
  ctx: SocketContext,
  msg: SocketMessage<'mcp:register-external-tools'>,
): Promise<void> {
  // Client sends external MCP tool schemas to merge into the session tool list.
  if (!ctx.authenticatedSessionId) return
  const session = getSession(ctx.authenticatedSessionId)
  if (!session) return

  const externalTools = msg.tools as Array<{
    name: string
    description: string
    inputSchema: Record<string, unknown>
  }>
  if (!Array.isArray(externalTools)) return

  // This message is a complete external-tool snapshot. Replacing the
  // array removes tools from disabled/uninstalled/disconnected servers;
  // the previous name-based merge kept every disappeared old tool.
  const catalogChanged = replaceRegisteredTools(session, externalTools, 'register-external-tools')
  // How far each of the client's servers got in starting: a failure becomes a chat notice (PP-3).
  noteServerStarts(session, msg.servers, externalTools)

  debugLog('External MCP tools registered', {
    catalogChanged,
    sessionId: ctx.authenticatedSessionId,
    externalCount: externalTools.length,
    totalCount: session.registeredTools.length,
    tools: externalTools.map((t) => t.name),
  })
  return
}
export async function handleMcpRegisterExternalContent(
  ctx: SocketContext,
  msg: SocketMessage<'mcp:register-external-content'>,
): Promise<void> {
  if (!ctx.authenticatedSessionId) return
  const session = getSession(ctx.authenticatedSessionId)
  if (!session) return
  session.registeredResources = Array.isArray(msg.resources) ? msg.resources : []
  session.registeredResourceTemplates = Array.isArray(msg.resourceTemplates) ? msg.resourceTemplates : []
  session.registeredPrompts = Array.isArray(msg.prompts) ? msg.prompts : []
  debugLog('External MCP content registered', {
    sessionId: ctx.authenticatedSessionId,
    resourceCount: session.registeredResources.length,
    resourceTemplateCount: session.registeredResourceTemplates.length,
    promptCount: session.registeredPrompts.length,
  })
  return
}
