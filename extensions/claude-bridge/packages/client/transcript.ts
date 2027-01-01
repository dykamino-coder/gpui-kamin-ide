// @kamin/bridge-client/transcript — the transcript wire model: the records a
// server writes for a conversation, the blocks of their messages, and the
// pure rule that grows a streaming message by a delta. A public entry of its
// own, covered by CLIENT_API_VERSION like the root entry: a renderer or a
// program that reads transcripts imports the model from here, and so does
// @kamin/bridge-contracts (its jsonl-types and streaming-delta re-export this
// entry), so no consumer reaches into the package's internal paths.
export type {
  AttachmentBlock,
  CompactMetadata,
  EntryAttachment,
  ContentBlock,
  ImageBlock,
  JsonlEntry,
  JsonlStatus,
  RedactedThinkingBlock,
  TextBlock,
  ThinkingBlock,
  ToolReferenceBlock,
  ToolResultBlock,
  ToolUseBlock,
} from './session/transcript-model.js'
export { claimCommandRows, commandStays } from './session/command-rows.js'
export { pendingSubmissionRows, mergeSubmissionRows, type PendingSubmission, type PendingSubmissionRow } from './session/submission-rows.js'
export { appendStreamingText, STREAM_STUB_TTL_MS, type StreamingTextDelta } from './session/streaming-delta.js'

// Portable transcript operations shared by the server, renderer and client hosts.
export { agentReceipt, agentNotices, isAgentTerminal } from './session/agent-receipt.js'
export { AgentHistoryIndex, type AgentLink } from './session/agent-history-index.js'
export { AGENT_RETENTION, agentReplayFloor, compareAgentRows } from './session/agent-retention.js'
export { MessageDisplay } from './session/message-display.js'
export { stripMcpPrefix } from './session/mcp-tool-name.js'
export { lineEngine } from './session/line-engine.js'
export { childJournalModel } from './session/child-model.js'
export { entryOf, bundledModelName, historyModel } from './session/model-label.js'
export { assistantBlocks, mergeAssistantEntry, foldAssistantEntries, foldAssistantParts, type AssistantPart, type PartBlocks } from './session/assistant-parts.js'
export { progressNotes, type NoteRecord, type ProgressNote } from './session/progress-notes.js'
export { compactionAfter, endsCompaction, type CompactionMarker, type RunningCompaction } from './session/compaction-progress.js'
export { orderEntries, appendInOrder, prependInOrder, carryOrder, minimumOrdinal, recordTime } from './session/order-entries.js'
export { heldBefore } from './session/held-before.js'
export { asked, type Asked } from './session/asked-calls.js'
export { lateAnswerKind, planAnswerMessage, questionAnswerMessage } from './session/late-answer.js'
export { QUESTION_CHANNELS, QuestionLedger, uniqueQuestionOwner, type QuestionFrame } from './session/question-ledger.js'
export { MAX_CLAIM_ROWS, MAX_CLAIM_TABS, TranscriptClaims, boundClaims } from './session/transcript-claims.js'
export { PendingHistory } from './session/pending-history.js'
export { RangeTransitions, type RangeTransition } from './session/range-transitions.js'
export { isChatStoredEntry } from './session/chat-stored-entries.js'
export { TranscriptDiagnostics, diagnosticPreview, diagnosticRow } from './session/transcript-diagnostics.js'
export { NON_RENDERING_ENTRY_TYPES, SYNTHETIC_USER_TEXTS } from './session/transcript-noise.js'
export { projectAgentReplayRow, projectForTools } from './session/tools-projection.js'
export { RESUME_NOT_FOUND, resumeNotFoundError } from './session/resume-not-found.js'
export { STOPPED_CALL } from './session/stopped-call.js'
export { recentToolUsage } from './session/recent-tool-usage.js'
export { activeBranchIds, branchView, type BranchRow, type BranchView } from './session/active-branch.js'
export { BranchSegments } from './session/branch-segments.js'
export { rewoundFrom } from './session/rewind-row.js'
export { ConversationMessageCounter, countConversationMessages } from './session/conversation-messages.js'
export {
  asUserRecord, conversationContent, conversationRecordKind, conversationText, isAssistantNotice, isConversationMessage,
  type ConversationRecord, type ConversationRecordKind,
} from './session/conversation-records.js'
export { isSubagentRecord, PEER_PREFIX, isPeerEnvelope, isPeerMessage, isServiceEnvelope, isMainChatUserEntry, userText, type TranscriptUserRow } from './session/transcript-roles.js'
export { TASK_STATUSES, TASK_STATUS_WORD, isTaskStatus, isKnownTaskStatus, parseHookWake, parseMcpTaskNotification, parseTaskNotification, taskNotificationContent, taskNotificationText, type TaskNotification, type TaskStatus, type KnownTaskStatus } from './session/task-notification.js'
export { FileReceiptIndex, replayKeys, rowKey } from './session/replay-keys.js'
export { parseTodos, todoCounts, TODO_ID, TODO_STATUSES, type TodoItem, type TodoStatus } from './session/todo-list.js'
export { inputPrompts, hasCliXmlTags, PROMPT_LIMIT, type EarlierPrompts } from './session/input-prompts.js'
