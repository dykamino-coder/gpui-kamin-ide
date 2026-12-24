// Engine, question, title, identity and activity frames of a tab.
import { SessionActivity } from '../session/session-activity.js'
import type { SessionActivityFrame } from '../session/session-activity-frame.js'
import type { ReadyHandlerCtx, ServerFrame } from './server-frame-types.js'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import type { ServerMessage } from '@kamin/bridge-contracts/mcp-protocol'
import type { SessionUsage } from '@kamin/bridge-contracts/types'
import type { SubmissionUpdate } from '@kamin/bridge-submissions'

/** Handles an engine, question or session-info frame; false when the frame is not one. */
export function infoFrame(msg: ServerFrame, ctx: ReadyHandlerCtx): boolean {
  const rules = ctx.rules
  switch (msg.type) {
    // Engine-level replies (not bound to the transcript): the user's main
    // agent, the GPT model list and the ChatGPT sign-in gate of a codex chat.
    case 'agent:preferences': {
      const { type: _type, ...data } = msg
      if (rules.isAgentEngine(data.defaultEngine)) ctx.notifyAgentPreferences?.(data.defaultEngine)
      if (Array.isArray(data.engines)) ctx.noteEngines?.(data.engines.filter(info => rules.isAgentEngine(info?.id)))
      emitPageEvent(ctx.window.webContents, 'agent-preferences', ctx.tabId, data)
      break
    }

    case 'codex:models': {
      const { type: _type, ...data } = msg
      emitPageEvent(ctx.window.webContents, 'codex-models', ctx.tabId, { ...data, models: Array.isArray(data.models) ? data.models : [] })
      break
    }

    case 'engine:models': {
      const { type: _type, ...data } = msg
      emitPageEvent(ctx.window.webContents, 'engine-models', ctx.tabId, {
        ...data,
        engine: rules.isAgentEngine(data.engine) ? data.engine : null,
        models: Array.isArray(data.models) ? data.models : [],
      })
      break
    }

    case 'codex:auth': {
      const { type: _type, sessionId: _sessionId, ...data } = msg as Extract<ServerMessage, { type: 'codex:auth' }>
      emitPageEvent(ctx.window.webContents, 'codex-auth', ctx.tabId, data)
      break
    }

    case 'mcp:call':
      ctx.handleMcpCall(msg)
      break

    case 'hook:execute':
      ctx.handleHookExecute(msg)
      break

    case 'elicitation:request': {
      const requestId = (msg as any).requestId as string
      const toolName = (msg as any).toolName as string
      const message = (msg as any).message as string
      if (ctx.notifyElicitationRequest({ requestId, toolName, message }) === false) break
      emitPageEvent(ctx.window.webContents, 'elicitation-request', ctx.tabId, {
        requestId, toolName, message,
        requestedSchema: (msg as any).requestedSchema,
        ...((msg as any).permission ? { permission: (msg as any).permission } : {}),
        ...(typeof (msg as any).askedAt === 'number' ? { askedAt: (msg as any).askedAt } : {}),
      })
      break
    }

    case 'elicitation:resolved': {
      const requestId = (msg as any).requestId
      if (typeof requestId === 'string') ctx.settleElicitation(requestId)
      break
    }

    case 'session:open-requests': {
      const ids = (list: unknown) => (Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string') : null)
      const elicitations = ids(msg.elicitations)
      const mcpCalls = ids(msg.mcpCalls)
      // A malformed list proves nothing absent: no card closes on it.
      if (elicitations && mcpCalls) ctx.reconcileOpenRequests({ elicitations, mcpCalls })
      break
    }

    case 'session:agent-spawned':
      emitPageEvent(ctx.window.webContents, 'agent-spawned', ctx.tabId, {
        parentSessionId: (msg as any).parentSessionId,
        childSessionId: (msg as any).childSessionId,
        agentName: (msg as any).agentName,
        description: (msg as any).description,
      })
      break

    case 'session:usage': {
      // Live limits / context fill parsed server-side from the CLI status
      // line (session-statusline.ts). Forwarded as-is to the chat webview.
      const usage = (msg as Extract<ServerMessage, { type: 'session:usage' }>).usage as SessionUsage | null | undefined
      if (usage && typeof usage === 'object') {
        ctx.noteUsage(usage)
        emitPageEvent(ctx.window.webContents, 'session:usage', ctx.tabId, usage)
      }
      break
    }

    case 'session:cost': {
      // The conversation's cost over its whole journal (server conversation-cost-publisher.ts).
      const cost = (msg as Extract<ServerMessage, { type: 'session:cost' }>).cost
      if (cost && typeof cost === 'object') {
        ctx.noteCost(cost)
        emitPageEvent(ctx.window.webContents, 'session:cost', ctx.tabId, cost)
      }
      break
    }

    case 'session:title': {
      // Empty: the session moved to another chat, which has no title yet.
      const title = (msg as any).title as unknown
      if (typeof title === 'string') {
        emitPageEvent(ctx.window.webContents, 'session:title', ctx.tabId, title)
        ctx.notifySessionTitle(title)
      }
      break
    }

    case 'session:conversation-id': {
      const conversationId = (msg as any).conversationId as string
      if (conversationId && ctx.setConversationId(conversationId, msg.revision, msg.sessionId)) {
        ctx.notifyConversationId(conversationId, typeof msg.continues === 'string' ? msg.continues : undefined)
      }
      break
    }

    case 'session:submission':
      emitPageEvent(ctx.window.webContents, 'session:submission', ctx.tabId, msg as unknown as SubmissionUpdate)
      break

    case 'session:activity': {
      const activity = (ctx.activity ??= new SessionActivity()).read(msg as unknown as SessionActivityFrame)
      emitPageEvent(ctx.window.webContents, 'session:activity', ctx.tabId, activity)
      if (activity.hibernation || typeof msg.isWorking !== 'boolean') break
      ctx.trackActivityForIdle(activity.rawTitle, msg.isWorking, activity.hookDriven)
      ctx.notifyActivity(msg.isWorking, activity.hookDriven)
      break
    }

    case 'session:claude-permissions': {
      if (typeof msg.sessionId !== 'string' || !Array.isArray(msg.available)) break
      const { available, selected, requested, reason } = msg
      ctx.noteClaudePermissions?.({
        available: available.filter((mode): mode is string => typeof mode === 'string'),
        selected: typeof selected === 'string' ? selected : undefined,
        requested: typeof requested === 'string' ? requested : undefined,
        reason: typeof reason === 'string' ? reason : undefined,
      }, msg.sessionId)
      ctx.notifySessionInfo()
      break
    }

    case 'session:delete-result': {
      if (typeof msg.conversationId !== 'string') break
      ctx.settleDeletion?.(msg.conversationId, msg.ok === true, typeof msg.error === 'string' ? msg.error : undefined)
      break
    }

    case 'session:codex-collaboration':
      if (typeof msg.sessionId !== 'string' || !msg.sessionId || !rules.isCollaborationState(msg.codexCollaboration)) break
      ctx.noteCollaboration?.(msg.codexCollaboration)
      ctx.notifySessionInfo()
      break

    default:
      return false
  }
  return true
}
