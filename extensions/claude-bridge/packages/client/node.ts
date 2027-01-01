// @kamin/bridge-client/node: the Node side of a host. Importing it installs
// the local-disk transcript storage for the host modules (@kamin/bridge-client/host).
import { useTranscriptStorage } from './host/transcript-storage.js'
import { nodeTranscriptStorage } from './node/transcript-storage.js'

useTranscriptStorage(nodeTranscriptStorage)

export { nodeTranscriptStorage }
export { TranscriptFile } from './node/transcript-file.js'
export { retryHeld } from './node/held-file.js'
export { conversationRef } from './node/conversation-ref.js'
export { mcpDiagnostic } from './node/mcp-diagnostics.js'
export { McpExecutorJournal, nodeJournalStore } from './node/journal-store.js'
export { nodeSocketFactory, relayQuestions, SESSION_PROBE_MS, type NodeWebSocket, type NodeWebSocketConstructor } from './node/session-socket.js'
