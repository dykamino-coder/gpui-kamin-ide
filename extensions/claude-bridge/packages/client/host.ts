// @kamin/bridge-client/host — the host-side pieces of a tab (KaminIDE's connection
// manager): its tool calls, questions, Commands view and conversation deletion.
// A host gives each its ports; none imports anything of an application.
export { TabMcpCalls, RECENT_CALL_MS } from './host/mcp-calls.js'
export type { McpCall, McpCallsPort, McpEnding, McpExecutor, McpOutcome, McpResults, McpTransport } from './host/mcp-types.js'
export { TabElicitations, type ElicitationAction, type ElicitationPort } from './host/elicitations.js'
export { TabCommands, sameData, type CommandRow, type CommandSnapshotOf, type LocalShells } from './host/commands.js'
export { ConversationDeletion, DELETION_TIMEOUT_MS, type DeletionResult } from './host/deletion.js'
export { McpResultOutbox, MCP_RESULT_LIMITS, utf8Length, type McpResultDiagnostic, type McpResultOptions } from './host/mcp-results.js'
// Small per-tab state both clients run.
export * from './host/session-idle-tracker.js'
export * from './host/terminal-drawn-relay.js'
export * from './host/frame-identity.js'
export * from './session/segment-index-cache.js'
export * from './host/reconnect-resync.js'
export * from './session/entry-key-index.js'
export * from './session/session-activity.js'
export * from './session/session-activity-frame.js'
export * from './host/connection-state.js'
export * from './host/elicitation-relay.js'
// One MCP tool call: permission, execution through the host's tools, delivery.
export * from './host/mcp-pipeline-types.js'
export * from './host/mcp-permission.js'
export * from './host/mcp-pipeline.js'
// The durable task executor and its journal (files through a JournalStore port).
export * from './host/mcp-receipts.js'
export * from './host/mcp-journal.js'
export * from './host/mcp-task-executor.js'
// A tab's transcript state: the replay window, live streams, agent transcripts and view batches.
export * from './session/chat-replay-window.js'
export * from './host/live-stream-cache.js'
export * from './host/subagent-cache.js'
export * from './host/jsonl-batcher.js'
// The dispatch of a tab's server frames.
export * from './host/server-frame-types.js'
export * from './host/server-frames.js'
export { sessionFrame } from './host/session-frames.js'
export { infoFrame } from './host/info-frames.js'
export { transcriptFrame } from './host/transcript-frames.js'
// Where transcript copies and downloads are stored (the Node storage: @kamin/bridge-client/node).
export * from './host/transcript-storage.js'
// Session ends, refused drafts, start fields and help cards of a tab.
export { closeSessionEndTransports, waitForSessionClosed, type ClosingSocket } from './host/session-close.js'
export { MAX_REFUSAL_RESTORES, RefusalRestores, type CheckedDraft, type RefusalRestore } from './host/refusal-restores.js'
export { hostStartFields } from './host/session-start-fields.js'
export { SessionHelpSnapshots, type HelpCard } from './host/session-help-snapshots.js'
