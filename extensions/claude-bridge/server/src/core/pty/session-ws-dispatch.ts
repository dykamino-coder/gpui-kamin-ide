import { handleSessionCreate } from './session-ws-create-handlers'
import { handleAgentSetDefaultEngine, handleCommandsClear } from './session-ws-commands-handlers'
import {
  handleSessionEnd,
  handleSessionInput,
  handleSessionInterrupt,
  handleSessionSubmitText,
  handleSessionWarm,
  handleSessionConversationIdAck,
  handleSessionSubmissionAction,
  handleSessionResize,
  handleSessionDrawn,
  handleSessionConsoleRequest,
} from './session-ws-input-handlers'
import {
  handleMcpTodoCheck,
  handleMcpProgress,
  handleMcpExecutorReady,
  handleMcpResponse,
  handleHookResponse,
  handleElicitationResponse,
} from './session-ws-mcp-handlers'
import { handleSessionResume } from './session-ws-resume-handlers'
import {
  handleSessionWorkspacePermission,
  handleSessionCodexCollaboration,
  handleSessionUpdateBasePrompt,
  handleSessionDeleteData,
  handleMcpRegisterExternalTools,
  handleMcpRegisterExternalContent,
} from './session-ws-configuration-handlers'
import { handleSessionChangeEffort } from './session-ws-settings-handlers'
import { handleSessionSwitchEngine } from './session-ws-switch-handlers'
import { handleJsonlSyncRequest, handleJsonlSubagentSelect } from './session-ws-history-handlers'
import { handleJsonlDownloadRequest } from './session-ws-download-handlers'
import { handleJsonlSegmentRequest } from './session-ws-segment-handlers'
import { handleHistoryRead } from './session-ws-history-read'
import { handleClientWsMessage } from './session-ws-policy'
import { getSession } from './session-manager'
import { refuseWire } from './session-wire-version'
import type { ClientToServerMsg } from '../types/ws'
import type { SocketContext, SocketMessage } from './session-ws-context'
type Handlers = { [K in ClientToServerMsg['type']]?: (ctx: SocketContext, msg: SocketMessage<K>) => Promise<void> }
const handlers: Handlers = {
  'session:create': handleSessionCreate,
  'agent:set-default-engine': handleAgentSetDefaultEngine,
  'codex:models': handleAgentSetDefaultEngine,
  'engine:models': handleAgentSetDefaultEngine,
  'session:end': handleSessionEnd,
  'session:input': handleSessionInput,
  'session:interrupt': handleSessionInterrupt,
  'session:submitText': handleSessionSubmitText,
  'session:warm': handleSessionWarm,
  'session:conversation-id-ack': handleSessionConversationIdAck,
  'session:submission-action': handleSessionSubmissionAction,
  'session:resize': handleSessionResize,
  'session:drawn': handleSessionDrawn,
  'session:console-request': handleSessionConsoleRequest,
  'commands:clear': handleCommandsClear,
  'commands:list': handleCommandsClear,
  'commands:report': handleCommandsClear,
  'commands:stop': handleCommandsClear,
  'commands:output': handleCommandsClear,
  'mcp:todo-check': handleMcpTodoCheck,
  'mcp:permission-check': handleMcpTodoCheck,
  'mcp:progress': handleMcpProgress,
  'mcp:executor-ready': handleMcpExecutorReady,
  'mcp:receipt': handleMcpExecutorReady,
  'mcp:response': handleMcpResponse,
  'mcp:denied': handleMcpResponse,
  'hook:response': handleHookResponse,
  'elicitation:response': handleElicitationResponse,
  'session:resume': handleSessionResume,
  'session:workspace-permission': handleSessionWorkspacePermission,
  'session:codex-collaboration': handleSessionCodexCollaboration,
  'session:change-effort': handleSessionChangeEffort,
  'session:change-model': handleSessionChangeEffort,
  'session:update-base-prompt': handleSessionUpdateBasePrompt,
  'session:switch-engine': handleSessionSwitchEngine,
  'session:delete-data': handleSessionDeleteData,
  'mcp:register-external-tools': handleMcpRegisterExternalTools,
  'mcp:register-external-content': handleMcpRegisterExternalContent,
  'history:read': handleHistoryRead,
  'jsonl:sync-request': handleJsonlSyncRequest,
  'jsonl:subagent-select': handleJsonlSubagentSelect,
  'jsonl:download-request': handleJsonlDownloadRequest,
  'jsonl:segment-request': handleJsonlSegmentRequest,
}
export async function dispatchSocketMessage(ctx: SocketContext, msg: ClientToServerMsg): Promise<void> {
  // The lookup uses the same discriminant as the mapped handler parameter.
  const handler = Object.hasOwn(handlers, msg.type)
    ? (handlers[msg.type] as ((ctx: SocketContext, msg: ClientToServerMsg) => Promise<void>) | undefined)
    : undefined
  const opens = msg.type === 'session:create' || msg.type === 'session:resume' || msg.type === 'history:read'
  if (opens && refuseWire(ctx.ws, msg.wire)) return
  if (handler) return handler(ctx, msg)
  handleClientWsMessage(ctx.ws, msg, ctx.authenticatedSessionId ? getSession(ctx.authenticatedSessionId) : undefined)
}
