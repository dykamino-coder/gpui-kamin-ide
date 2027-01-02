// The public entry is exactly what a program needs to open a chat without the
// IDE. Its export list is fixed here (a change is a contract change: README.md
// and CLIENT_API_VERSION), and no host or Node module is in its import graph.
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { CLIENT_API_VERSION } from '../index.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ts = createRequire(path.join(root, '..', '..', 'extension', 'package.json'))('typescript') as typeof import('typescript')

const PUBLIC = [
  'ACTION_NOT_SENT',
  'ASK_WAIT_MS',
  'ActionRefusal',
  'AssistantReply',
  'BridgeSession',
  'BridgeSessionOptions',
  'CHANGED_WARNING',
  'CLIENT_API_VERSION',
  'CLOSED_WARNING',
  'ContentBlock',
  'ConversationView',
  'HISTORY_REQUEST_MS',
  'IDENTIFIED_WAIT_MS',
  'HOLD_WARNING',
  'HistoryAnswer',
  'HistoryPage',
  'HistoryStatus',
  'INVALID_TOKEN_NOTICE',
  'NOT_FOUND_NOTICE',
  'READY_WAIT_MS',
  'RECONNECTING_REFUSAL',
  'RETURNED_BY_ESCAPE',
  'SETTLED_WAIT_MS',
  'SegmentIndex',
  'SessionError',
  'SessionErrorCode',
  'SessionHistoryView',
  'SessionRefusal',
  'SessionSocket',
  'SessionState',
  'SessionStatus',
  'SocketFactory',
  'SocketListener',
  'SubmissionUpdate',
  'ToolCall',
  'ToolCallContext',
  'SessionStartFields',
  'StartFrameFields',
  'ToolCallHandler',
  'TranscriptRecord',
  'TurnChange',
  'UNREADABLE_REFUSAL',
  'Unsubscribe',
  'WaitOptions',
  'WIRE',
  'WaitSignal',
  'WebSocketConstructor',
  'WireChannel',
  'WireRefusal',
  'WebSocketLike',
  'recordText',
  'webSocketFactory',
  'webSocketPort',
]

/** The ./http entry: the server's HTTP API. */
const HTTP = [
  'bridgeHttpBase',
  'BridgeHttp',
  'BridgeHttpOptions',
  'BridgeToken',
  'DeletionConnection',
  'DeletionResult',
  'DeletionServer',
  'ExportResult',
  'HttpAnswer',
  'HttpBody',
  'HttpError',
  'HttpFailure',
  'HttpFetch',
  'HttpForm',
  'HttpInit',
  'HttpMethod',
  'HttpRequest',
  'HttpResponse',
  'HttpRoute',
  'HttpRouteName',
  'HTTP_ROUTES',
  'HttpClient',
  'WORKSPACE_ROUTES',
  'RouteArgs',
  'RouteCall',
  'RouteParams',
  'RouteQuery',
  'routeTarget',
  'ServerVersion',
  'TokenOwner',
  'Transcript',
  'TranscriptProgress',
  'TranscriptSink',
  'deleteConversationOnServer',
  'exportTranscripts',
]

/** The ./transcript entry: the transcript wire model (contracts re-export it). */
const TRANSCRIPT = [
  'progressNotes',
  'NoteRecord',
  'ProgressNote',
  'claimCommandRows',
  'commandStays',
  'compactionAfter',
  'endsCompaction',
  'CompactionMarker',
  'RunningCompaction',
  'FileReceiptIndex',
  'replayKeys',
  'rowKey',
  'parseTodos',
  'todoCounts',
  'TODO_ID',
  'TODO_STATUSES',
  'TodoItem',
  'TodoStatus',
  'asked', 'Asked', 'lateAnswerKind', 'planAnswerMessage', 'questionAnswerMessage',
  'QUESTION_CHANNELS',
  'QuestionLedger',

  'uniqueQuestionOwner',
  'QuestionFrame',
  'MAX_CLAIM_ROWS',
  'MAX_CLAIM_TABS',
  'TranscriptClaims',
  'boundClaims',
  'activeBranchIds',
  'BranchRow',
  'BranchSegments',
  'rewoundFrom',
  'branchView',
  'BranchView',
  'TranscriptUserRow',
  'ConversationRecord',
  'ConversationRecordKind',
  'ConversationMessageCounter',
  'countConversationMessages',
  'conversationContent',
  'asUserRecord',
  'conversationRecordKind',
  'conversationText',
  'isAssistantNotice',
  'isConversationMessage',
  'isSubagentRecord',
  'PEER_PREFIX',
  'isPeerEnvelope',
  'isPeerMessage',
  'isServiceEnvelope',
  'isMainChatUserEntry',
  'userText',
  'inputPrompts',
  'EarlierPrompts',
  'PROMPT_LIMIT',
  'hasCliXmlTags',
  'TASK_STATUSES',
  'TASK_STATUS_WORD',
  'isTaskStatus',
  'isKnownTaskStatus',
  'TaskNotification',
  'parseHookWake',
  'parseMcpTaskNotification',
  'parseTaskNotification',
  'taskNotificationContent',
  'taskNotificationText',
  'KnownTaskStatus',
  'TaskStatus',
  'AGENT_RETENTION',
  'AgentHistoryIndex',
  'AgentLink',
  'AssistantPart',
  'CompactMetadata',
  'EntryAttachment',
  'NON_RENDERING_ENTRY_TYPES',
  'PartBlocks',
  'PendingHistory',
  'RESUME_NOT_FOUND',
  'STOPPED_CALL',
  'RangeTransition',
  'RangeTransitions',
  'SYNTHETIC_USER_TEXTS',
  'TranscriptDiagnostics',
  'agentNotices',
  'agentReceipt',
  'agentReplayFloor',
  'appendInOrder',
  'bundledModelName',
  'childJournalModel',
  'carryOrder',
  'compareAgentRows',
  'diagnosticPreview',
  'diagnosticRow',
  'entryOf',
  'assistantBlocks',
  'foldAssistantEntries',
  'foldAssistantParts',
  'historyModel',
  'isAgentTerminal',
  'isChatStoredEntry',
  'MessageDisplay',
  'stripMcpPrefix',
  'lineEngine',
  'mergeAssistantEntry',
  'minimumOrdinal',
  'heldBefore', 'orderEntries',
  'prependInOrder',
  'projectAgentReplayRow',
  'projectForTools',
  'recentToolUsage',
  'recordTime',
  'resumeNotFoundError',
  'AttachmentBlock',
  'ContentBlock',
  'ImageBlock',
  'JsonlEntry',
  'JsonlStatus',
  'RedactedThinkingBlock',
  'STREAM_STUB_TTL_MS',
  'StreamingTextDelta',
  'TextBlock',
  'ThinkingBlock',
  'ToolReferenceBlock',
  'ToolResultBlock',
  'ToolUseBlock',
  'appendStreamingText',
  'mergeSubmissionRows',
  'pendingSubmissionRows',
  'PendingSubmission',
  'PendingSubmissionRow',
]

const PROTOCOL = [
  'Liveness',
  'LinkLiveness',
  'LivenessWatch',
  'ReconnectSchedule',
  'RECONNECT_BASE_MS',
  'SOCKET_OPEN_TIMEOUT_MS',
  'UPDATE_CLOSE_CODE',
  'AGENT_ENGINES',
  'AgentEngine',
  'AgentEngineInfo',
  'EngineModelInfo',
  'LEGACY_ENGINE',
  'AgentSetDefaultEngineFrame',
  'ChatPermissionPolicy',
  'ClientMessage',
  'ClientTiming',
  'CodexModelsRequestFrame',
  'CollaborationMode',
  'CollaborationState',
  'CommandClientMessage',
  'CommandReport',
  'CommandSnapshot',
  'ConnectionConfig',
  'DEFAULT_WORKSPACE_PERMISSION',
  'DashboardEngineId',
  'ENGINE_ICONS',
  'ElicitationResponseFrame',
  'EngineBrandIcon',
  'EngineModelsRequestFrame',
  'EngineRefusalKind',
  'ExternalPromptDefinition',
  'ExternalResourceDefinition',
  'ExternalResourceTemplateDefinition',
  'HistoryCursor',
  'HistoryRange',
  'HistoryReadFrame',
  'HistoryRequest',
  'HookResponseFrame',
  'HostDeclarationFrame',
  'JsonlDownloadRequestFrame',
  'JsonlSegmentRequestFrame',
  'JsonlSyncRequestFrame',
  'KnownAgentEngine',
  'McpDeniedFrame',
  'McpResponseFrame',
  'McpServerStart',
  'PERMISSION_OPTIONS',
  'PERMISSION_RESET_NOTICE',
  'PermissionDecision',
  'PermissionSelection',
  'PermissionState',
  'PostHookRun',
  'RegisterExternalContentFrame',
  'RegisterExternalToolsFrame',
  'RunningCommand',
  'SessionActivityFrame',
  'SessionActivityUpdate',
  'SessionChangeEffortFrame',
  'SessionChangeModelFrame',
  'SessionConfigReadyFrame',
  'SessionConsoleRequestFrame',
  'SessionCreateMessage',
  'SessionDrawnFrame',
  'SessionEndFrame',
  'SessionInputFrame',
  'SessionInterruptFrame',
  'SessionResizeFrame',
  'SessionResumeFrame',
  'SessionSwitchEngineFrame',
  'ShellSnapshot',
  'ToolDefinition',
  'TransferFrame',
  'TransportFailure',
  'TurnStopState',
  'WIRE',
  'WIRE_HEADER',
  'WIRE_OLDEST',
  'WireAgreement',
  'WireChannel',
  'WireRefusal',
  'agreeWire',
  'canChooseCollaboration',
  'effectivePermission',
  'failureLabel',
  'isAgentEngine',
  'isCollaborationMode',
  'isCollaborationState',
  'knownFailure',
  'matchesRange',
  'nativePermission',
  'peerWire',
  'permissionSelection',
  'readWireAnswer',
  'readWireRefusal',
  'shortFailureLabel',
  'wireRefusalPrefix',
  'workspacePermission',
]

/** The ./chat-view entry: the rows a chat shows. */
const CHAT_VIEW = [
  'joinStepPages', 'feedKind', 'hiddenContext', 'delivery', 'taskState', 'serviceLabel', 'plainNotice', 'serviceFailure', 'singleLineNotice',
  'stoppedCallNotice', 'unfinishedCall',
  'ChatBlock', 'ChatRow', 'ChatRowMessage', 'MessageUsage', 'RenderModels',
  'archiveModel', 'RenderModel', 'displayRows', 'DisplayRows', 'TurnBoundaryContext',
  'buildToolResultMap', 'foldToolResultsInto', 'resultChars', 'ToolResults', 'PrependedSince',
  'ToolResult', 'ToolResultMap', 'entryIsVisible', 'groupChatSegment', 'isApiErrorEntry',
  'isInterruptUserEntry', 'isSkippedUserEntry', 'CompactSegmentRange', 'VisibilityCtx', 'groupConsecutiveToolCalls',
  'mergeAssistantEntriesByMessageId', 'surfaceNarrationThinking', 'isCommandAnswer', 'mergeConsecutiveCliEntries', 'foldTurnSteps',
  'isTurnSteps', 'workedMs', 'TURN_STEPS', 'CardWaits', 'FoldOptions',
  'TurnSteps', 'TurnStepsEntry', 'rowBlocks', 'isPromptRow', 'members',
  'stepLabel', 'toolUses', 'workedText', 'contentWithThinkingDuration', 'separateThinkingRows',
  'isCaveatOnlyEntry', 'isSyntheticUserText', 'isToolOnlyAssistantEntry', 'isToolResultEntry', 'isVisibleAttachment',
  'prettyToolName', 'RENDERABLE_ENTRY_TYPES', 'toolNamesInEntry', 'isReaderTool', 'askedQuestions', 'AskedQuestion', 'askedCall', 'askedRow', 'AskedRow', 'assistantHasVisibleContent',
  'compactSummaryText', 'endedPromptLine', 'systemEntryDraws', 'toolGroupDraws', 'turnEndNotice', 'TurnEndAction',
  'TurnEndNotice', 'turnRetry', 'TurnRetry', 'mergeRows', 'MergedRows',
  'RepeatedRow', 'SeenRows', 'answerOf', 'joinAnswer', 'joinAnswers',
  'answerIndex', 'growAnswer', 'isStub', 'renewStubs', 'retireStubs',
  'showSnapshot', 'stubHasContent', 'stubSuperseded', 'RetiredStub', 'agentBaseName',
  'agentIdentity', 'createAgentTree', 'findAgentByName', 'agentOfTranscript', 'AgentInfo',
  'AgentTree', 'ChildAgentRecord', 'TeamInfo', 'readAgentRecords', 'adoptChildIndex',
  'adoptChildTranscript', 'archivedAgents', 'AgentReplays', 'AGENT_REPLAY_STAGE_MAX', 'endSilentAgents',
  'joinFinishedAgents', 'takeFinishedAgents', 'isActiveAgent', 'partitionAgents', 'AgentPartition',
  'PartitionSide', 'TeamView', 'addAgentRecords', 'agentTranscriptFile', 'agentTranscriptKey',
  'agentTranscriptSelection', 'findAgentTranscript', 'isAgentFile', 'sameAgentFile', 'AgentTranscript',
  'AgentTranscriptRecord', 'AgentTranscripts', 'createPlanReader', 'PlanSnapshot', 'PlanTask',
  'PlanTaskStatus', 'createTodoReader', 'TodoSnapshot', 'TaskHistory', 'TaskReader',
  'TaskSource', 'projectTaskRows',
]

// One program for every check: building it takes seconds on a loaded machine.
let built: { names: string[]; http: string[]; transcript: string[]; protocol: string[]; composer: string[]; chatView: string[]; local: string[]; errors: string[]; views: Record<string, string[]> } | undefined
function entry() {
  return (built ??= program())
}

function program() {
  const config = ts.readConfigFile(path.join(root, 'tsconfig.json'), ts.sys.readFile).config
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, root)
  const entries = ['index.ts', 'http.ts', 'transcript.ts', 'protocol.ts', 'composer.ts', 'chat-view.ts'].map((file) => path.join(root, file))
  // The fixture is what a program writes against the typed options: it must compile.
  const program = ts.createProgram([...entries, path.join(root, 'runtime.d.ts'), path.join(root, 'test/typed-options.fixture.ts')], { ...options, noEmit: true })
  const checker = program.getTypeChecker()
  const modules = entries.map((entry) => checker.getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(entry)!)!))
  const [names, http, transcript, protocol, composer, chatView] = modules.map((symbols) => symbols.map((s) => s.name))
  // What a program reaches through the session's nested objects.
  const session = checker.getDeclaredTypeOfSymbol(modules[0]!.find((s) => s.name === 'BridgeSession')!)
  const members = (property: string) =>
    checker.getTypeOfSymbol(session.getProperty(property)!).getProperties().map((s) => s.name).sort()
  const views = { history: members('history'), conversation: members('conversation') }
  const local = program
    .getSourceFiles()
    .map((f) => path.relative(root, f.fileName).replaceAll('\\', '/'))
    .filter((f) => !f.startsWith('..') && !f.includes('node_modules'))
  return { names: names!, http: http!, transcript: transcript!, protocol: protocol!, composer: composer!, chatView: chatView!, local, views, errors: ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')) }
}

it('exports exactly the public contract and its API version', { timeout: 60_000 }, () => {
  const { names, errors } = entry()
  expect(errors).toEqual([])
  expect([...names].sort()).toEqual([...PUBLIC].sort())
  expect(CLIENT_API_VERSION).toBe(10)
})

it('exports exactly the HTTP API from ./http', { timeout: 60_000 }, () => {
  expect([...entry().http].sort()).toEqual([...HTTP].sort())
})

it('exports the portable composer contract from ./composer', () => {
  expect([...entry().composer].sort()).toEqual([
    'WorkspaceDraft', 'WorkspaceDraftState', 'WorkspaceDraftUpdate', 'WorkspaceDraftReply', 'WorkspaceDraftWireReply',
    'WorkspaceDraftWireState', 'CheckedDraft', 'RefusalRestore', 'ReturnedOver', 'emptyDraft', 'draftOf', 'validAttachment',
    'attachmentLabel', 'unrestoredNotice', 'sentAttachment', 'MAX_DRAFT_BYTES', 'utf8Bytes', 'formatBytes',
    'messageTooLarge', 'hasImageDataPrefix', 'MAX_REOPEN_IMAGE_BYTES', 'imageExtensions', 'imageMime', 'imageFileName',
    'clipboardImageName', 'isUploadPath', 'isFolderUploadPath', 'isUploadedImage', 'canRestorePreview', 'ShownMessage',
    'wholeDraft', 'DraftStatus', 'WorkspaceDraftCalls', 'WorkspaceDraftClient', 'connectWorkspaceDrafts',
    'DraftTransport', 'DraftEvents', 'WorkspaceDrafts',
    'CLAUDE_MODELS', 'DEFAULT_MODEL_ID', 'isPreviousClaudeModel', 'previousClaudeFamily',
    'modelOption', 'modelOptions', 'modelsOf', 'pickedModel', 'planModelSelection', 'selectedOption', 'ModelOption', 'ModelSelection',
    'AUTO_EFFORT', 'EFFORT_OPTIONS', 'effortMenuOptions', 'effortShown', 'levelOption', 'reportedEffortOptions', 'variantEffortOf',
    'EffortOption',
    'commandList', 'enterInCommands', 'moveInCommands', 'CommandEnter', 'CommandList',
  ].sort())
})

it('exports exactly the transcript model from ./transcript', { timeout: 60_000 }, () => {
  expect([...entry().transcript].sort()).toEqual([...TRANSCRIPT].sort())
})

it('exports exactly the rows of a chat from ./chat-view', { timeout: 60_000 }, () => {
  expect([...entry().chatView].sort()).toEqual([...CHAT_VIEW].sort())
})

it('exports the wire contracts from ./protocol', { timeout: 60_000 }, () => {
  expect([...entry().protocol].sort()).toEqual([...PROTOCOL].sort())
})

it('keeps host and Node modules out of the public import graphs', { timeout: 60_000 }, () => {
  const { local } = entry()
  expect(local).toContain('session/bridge-session.ts')
  expect(local.filter((f) => /^(host|node)\b|^host\.ts$|^node\.ts$/.test(f))).toEqual([])
})

it('gives programs narrow views of the history and the conversation', { timeout: 60_000 }, () => {
  // No receive/reset of the pager, no identity machine to move by hand.
  expect(entry().views).toEqual({
    history: ['older', 'olderPage', 'onPage', 'onStatus', 'replayComplete', 'segment', 'segmentIndex', 'segmentPage'],
    conversation: ['id', 'identified', 'retry', 'startNew'],
  })
})
