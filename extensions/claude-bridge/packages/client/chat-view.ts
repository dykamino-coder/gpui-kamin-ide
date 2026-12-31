// @kamin/bridge-client/chat-view — what a chat shows of its stored rows, without
// drawing it: the records of one message as one row, calls in bursts, the rows the
// reader never sees left out, the steps of each turn folded with the time it worked.
// A public entry of its own, covered by CLIENT_API_VERSION like the root entry.
// Bridge's own page draws exactly these rows.
export type { ChatBlock, ChatRow, ChatRowMessage, MessageUsage } from './view/chat-row.js'

// A segment of the chat as its rows, kept while nothing but live text changes.
export { RenderModels, archiveModel, type RenderModel } from './view/render-model.js'
export { displayRows, type DisplayRows, type TurnBoundaryContext } from './view/display-rows.js'
export { unfinishedCall, stoppedCallNotice } from './view/unfinished-calls.js'
export { buildToolResultMap, foldToolResultsInto, resultChars, ToolResults, type PrependedSince, type ToolResult, type ToolResultMap } from './view/tool-results.js'
export {
  entryIsVisible, groupChatSegment, isApiErrorEntry, isInterruptUserEntry, isSkippedUserEntry,
  type CompactSegmentRange, type VisibilityCtx,
} from './view/visible-rows.js'
export { groupConsecutiveToolCalls, mergeAssistantEntriesByMessageId, surfaceNarrationThinking } from './view/group-rows.js'
export { isCommandAnswer, mergeConsecutiveCliEntries } from './view/cli-command-merge.js'

// The steps of a turn, folded.
export { joinStepPages, foldTurnSteps, isTurnSteps, workedMs, TURN_STEPS, type CardWaits, type FoldOptions, type TurnSteps, type TurnStepsEntry } from './view/turn-steps.js'
export { blocks as rowBlocks, isPromptRow, members, stepLabel, toolUses, workedText } from './view/turn-step-rows.js'
export { contentWithThinkingDuration } from './view/thinking-duration.js'
export { separateThinkingRows } from './view/thinking-rows.js'

// What one row is.
export {
  isCaveatOnlyEntry, isSyntheticUserText, isToolOnlyAssistantEntry, isToolResultEntry, isVisibleAttachment,
  prettyToolName, RENDERABLE_ENTRY_TYPES, toolNamesInEntry,
} from './view/row-kinds.js'
export { isReaderTool } from './view/reader-tools.js'
export { askedQuestions, type AskedQuestion } from './view/asked-questions.js'
export { askedCall, askedRow, type AskedRow } from './view/asked-row.js'
export { assistantHasVisibleContent, compactSummaryText, endedPromptLine, systemEntryDraws, toolGroupDraws } from './view/entry-draws.js'
export { turnEndNotice, type TurnEndAction, type TurnEndNotice } from './view/turn-end-notice.js'
export { turnRetry, type TurnRetry } from './view/turn-retry.js'

// The rows a chat holds: stored ones join them, and an answer grows as it streams.
export { mergeRows, type MergedRows, type RepeatedRow, type SeenRows } from './view/answers/merge-rows.js'
export { answerOf, joinAnswer, joinAnswers } from './view/answers/answer-rows.js'
export { answerIndex } from './view/answers/answer-index.js'
export { growAnswer, isStub, renewStubs, retireStubs, showSnapshot, stubHasContent, stubSuperseded, type RetiredStub } from './view/answers/streamed-answer.js'

// The agents and teams of the chat.
export { agentBaseName, agentIdentity, createAgentTree, findAgentByName, agentOfTranscript, type AgentInfo, type AgentTree, type ChildAgentRecord, type TeamInfo } from './view/agents/agent-tree.js'
export { readAgentRecords } from './view/agents/agent-records.js'
export { adoptChildIndex, adoptChildTranscript, archivedAgents } from './view/agents/child-agents.js'
export { AgentReplays, AGENT_REPLAY_STAGE_MAX } from './view/agents/agent-replays.js'
export { endSilentAgents, joinFinishedAgents, takeFinishedAgents } from './view/agents/finished-agents.js'
export { isActiveAgent, partitionAgents, type AgentPartition, type PartitionSide, type TeamView } from './view/agents/agent-partition.js'
export {
  addAgentRecords, agentTranscriptFile, agentTranscriptKey, agentTranscriptSelection, findAgentTranscript, isAgentFile, sameAgentFile,
  type AgentTranscript, type AgentTranscriptRecord, type AgentTranscripts,
} from './view/agents/agent-transcripts.js'

// The plan and the todo list of the chat.
export { createPlanReader, type PlanSnapshot, type PlanTask, type PlanTaskStatus } from './view/tasks/plan.js'
export { createTodoReader, type TodoSnapshot } from './view/tasks/todos.js'
export type { TaskHistory, TaskReader, TaskSource } from './view/tasks/task-reader.js'
export { projectTaskRows } from './view/tasks/task-rows.js'

export { feedKind, hiddenContext, delivery, taskState, serviceLabel, plainNotice, serviceFailure, singleLineNotice } from './view/services/index.js'
