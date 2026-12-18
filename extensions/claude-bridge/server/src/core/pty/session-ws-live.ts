// Binding a client socket to a session whose engine is still running. A resume
// of a live conversation and a tab's reconnect to its previous session
// (`session:create` with `previousSessionId`) differ only in how the session
// was found; both continue it here instead of starting another engine.
import { sendFrameNow } from './session-wire'
import { WebSocket as WS } from 'ws'
import type { PtySession } from '../types/pty'
import type { SessionCreateMessage as WsMsgSessionCreate } from '@kamin/bridge-contracts/session-create-message'
import type { WsMsgSessionResume } from '../types/ws'
import { workspacePermission } from '@kamin/bridge-contracts/permission-policy'
import { lifecycleLog } from '../logging/lifecycle'
import { publishClaudePermissions } from './claude-permissions'
import { normalizeHostDeclaration, sameHostDeclaration } from './host-declaration'
import { applyBasePromptUpdate } from './instruction-note'
import { notifyToolListChanged, replaceRegisteredTools } from './mcp-tool-notify'
import { synchronizeAttachedSession } from './session-attach-configuration'
import { declareConversationIdentity } from './session-conversation-identity'
import { codexBinding } from './session-codex'
import { INPUT_BUDGET } from './session-input-budget'
import { destroySession, getSession, reattachSession } from './session-manager'
import { sendAgentPreferences } from './session-ws-agent'
import type { ConfigMailbox } from './session-ws-opening'
import { SESSION_PROTOCOLS } from './client-elicitation'

export interface LiveAttach {
  live: PtySession
  ws: WS
  tokenId: string
  msg: WsMsgSessionCreate | WsMsgSessionResume
  mailbox: ConfigMailbox
  /** sessionId → bound socket, and tokenId → sockets (session-ws maps). */
  sockets: Map<string, WS>
  tokenSockets: Map<string, Set<WS>>
  broadcastTree(tokenId: string): void
  /** Extra `session:created` fields (an engine notice of a new chat). */
  created?: Record<string, unknown>
}

/** Sockets that took a running session over by resuming its conversation:
 *  another window that opened the chat, not the tab that started it. */
const resumedBy = new WeakSet<WS>()

export function attachLiveSession(o: LiveAttach): void {
  const { live, ws, msg } = o
  if (msg.type === 'session:resume') resumedBy.add(ws)
  if (msg.basePrompt !== undefined) applyBasePromptUpdate(live, msg.basePrompt)
  const oldWs = o.sockets.get(live.id)
  o.sockets.set(live.id, ws)
  if (oldWs && oldWs !== ws) {
    // Steal: a zombie WS is still bound (half-open socket) — close it; its
    // close handler is a no-op because the map no longer points at it.
    try {
      oldWs.close(4003, 'Session reattached from another client')
    } catch {
      /* ignore */
    }
  }
  if (!o.tokenSockets.has(o.tokenId)) o.tokenSockets.set(o.tokenId, new Set())
  o.tokenSockets.get(o.tokenId)!.add(ws)
  // Reattach does not recreate the session: the stream protocol and the host
  // declaration belong to the client attached now (an old client reattaching a
  // session first created by a new one, or a different host kind).
  live.streamProtocol = msg.protocolVersion ?? 0
  const declared = normalizeHostDeclaration(msg.host)
  const hostChanged = !sameHostDeclaration(live.host, declared)
  live.host = declared
  sendFrameNow(ws, {
    type: 'session:created',
    ...SESSION_PROTOCOLS,
    inputBytes: INPUT_BUDGET.bytes,
    sessionId: live.id,
    mcpTaskOwner: live.mcpEndpoint?.id,
    codexCollaboration: codexBinding(live)?.agent.collaboration,
    effort: live.effort,
    model: live.model,
    settingsDir: live.settingsDir,
    reattached: true,
    engine: live.engine ?? 'claude',
    ...o.created,
  })
  synchronizeAttachedSession({
    session: live,
    ws,
    mailbox: o.mailbox,
    config: msg,
    permission: workspacePermission(msg.workspacePermission),
    owns: () => getSession(live.id) === live && o.sockets.get(live.id) === ws && ws.readyState === ws.OPEN,
  })
  // The replayed PTY buffer must follow session:created.
  reattachSession(live, ws)
  void sendAgentPreferences(ws, o.tokenId)
  publishClaudePermissions(live)
  // The reused CLI keeps its MCP connection: announce a changed catalog
  // instead of silently swapping the snapshot.
  if (Array.isArray(msg.externalTools)) replaceRegisteredTools(live, msg.externalTools, 'reattach')
  if (hostChanged && live.mcpInitialized) notifyToolListChanged(live.id)
  if (live.cliConversationId) {
    lifecycleLog('conversation_id', {
      sessionId: live.id,
      conversationId: live.cliConversationId,
      previousConversationId: msg.type === 'session:resume' ? msg.conversationId : undefined,
      idSource: 'reattach',
    })
    declareConversationIdentity(live, live.cliConversationId)
  }
  // Re-emit the full transcript so the fresh client rebuilds its chat state.
  live.jsonlWatcher?.replayAll?.(msg.history)
  o.broadcastTree(o.tokenId)
}

/** What a `session:create` would start, to tell whether a previous session serves it. */
export interface CreateWant {
  engine: string
  cwd: string
  model?: string
}

/**
 * A tab's `session:create` names the session it had before its socket dropped.
 * One session per tab: that session is returned for reuse when it can serve
 * this create, otherwise it is ended before the new one starts. It is taken
 * from the tab's own socket that has not closed yet (half-open after a network
 * cut), but not from a socket that resumed its conversation: another window
 * opened that chat, and it is that window's now.
 */
export function claimPreviousSession(o: {
  previousSessionId: unknown
  tokenId: string
  ws: WS
  holder: WS | undefined
  want: CreateWant
}): PtySession | undefined {
  if (typeof o.previousSessionId !== 'string') return undefined
  const previous = getSession(o.previousSessionId)
  if (!previous || previous.tokenId !== o.tokenId || previous.state !== 'running') return undefined
  const holder = o.holder !== o.ws && o.holder?.readyState === WS.OPEN ? o.holder : undefined
  if (holder && resumedBy.has(holder)) return undefined
  if (serves(previous, o.want)) return previous
  destroySession(previous.id, 'replace_start')
  return undefined
}

function serves(session: PtySession, want: CreateWant): boolean {
  if ((session.engine ?? 'claude') !== want.engine || session.cwd !== want.cwd) return false
  return want.model === undefined || session.model === want.model || session.launchConfig?.model === want.model
}
