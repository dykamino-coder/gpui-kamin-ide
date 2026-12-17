// Frames a client sends on /ws/session. Declared once, in the contracts package
// (client-frames.ts), for the client library and this server alike; these are
// the server's names for them.
export type {
  ClientMessage as ClientToServerMsg,
  CommandClientMessage,
  ElicitationResponseFrame as WsMsgElicitationResponse,
  McpDeniedFrame as WsMsgMcpDenied,
  McpResponseFrame as WsMsgMcpResponse,
  SessionChangeEffortFrame as WsMsgSessionChangeEffort,
  SessionChangeModelFrame as WsMsgSessionChangeModel,
  SessionConfigReadyFrame as WsMsgSessionConfigReady,
  SessionCreateMessage as WsMsgSessionCreate,
  SessionDrawnFrame as WsMsgSessionDrawn,
  SessionEndFrame as WsMsgSessionEnd,
  SessionInputFrame as WsMsgSessionInput,
  SessionInterruptFrame as WsMsgSessionInterrupt,
  SessionResizeFrame as WsMsgSessionResize,
  SessionResumeFrame as WsMsgSessionResume,
  SessionSwitchEngineFrame as WsMsgSessionSwitchEngine,
} from '@kamin/bridge-contracts/client-frames'
export type {
  AgentSetDefaultEngineFrame as WsMsgAgentSetDefaultEngine,
  CodexModelsRequestFrame as WsMsgCodexModelsRequest,
  EngineModelsRequestFrame as WsMsgEngineModelsRequest,
  HookResponseFrame as WsMsgHookResponse,
  JsonlDownloadRequestFrame as WsMsgJsonlDownloadRequest,
  JsonlSegmentRequestFrame as WsMsgJsonlSegmentRequest,
  JsonlSyncRequestFrame as WsMsgJsonlSyncRequest,
  RegisterExternalContentFrame as WsMsgRegisterExternalContent,
  RegisterExternalToolsFrame as WsMsgRegisterExternalTools,
} from '@kamin/bridge-contracts/client-frames-transfer'
export type WsMsgSessionSubmitText = import('@kamin/bridge-submissions').SubmissionRequest
export type WsMsgSessionUpdateBasePrompt = { type: 'session:update-base-prompt'; basePrompt: string }
export type WsMsgSessionDeleteData = { type: 'session:delete-data'; conversationId: string }
export type { ServerMessage } from '@kamin/bridge-contracts/mcp-protocol'
