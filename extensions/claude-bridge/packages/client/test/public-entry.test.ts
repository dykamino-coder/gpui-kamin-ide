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
]

// One program for every check: building it takes seconds on a loaded machine.
let built: { names: string[]; http: string[]; transcript: string[]; local: string[]; errors: string[]; views: Record<string, string[]> } | undefined
function entry() {
  return (built ??= program())
}

function program() {
  const config = ts.readConfigFile(path.join(root, 'tsconfig.json'), ts.sys.readFile).config
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, root)
  const entries = ['index.ts', 'http.ts', 'transcript.ts'].map((file) => path.join(root, file))
  // The fixture is what a program writes against the typed options: it must compile.
  const program = ts.createProgram([...entries, path.join(root, 'runtime.d.ts'), path.join(root, 'test/typed-options.fixture.ts')], { ...options, noEmit: true })
  const checker = program.getTypeChecker()
  const modules = entries.map((entry) => checker.getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(entry)!)!))
  const [names, http, transcript] = modules.map((symbols) => symbols.map((s) => s.name))
  // What a program reaches through the session's nested objects.
  const session = checker.getDeclaredTypeOfSymbol(modules[0]!.find((s) => s.name === 'BridgeSession')!)
  const members = (property: string) =>
    checker.getTypeOfSymbol(session.getProperty(property)!).getProperties().map((s) => s.name).sort()
  const views = { history: members('history'), conversation: members('conversation') }
  const local = program
    .getSourceFiles()
    .map((f) => path.relative(root, f.fileName).replaceAll('\\', '/'))
    .filter((f) => !f.startsWith('..') && !f.includes('node_modules'))
  return { names: names!, http: http!, transcript: transcript!, local, views, errors: ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')) }
}

it('exports exactly the public contract, version 9', { timeout: 60_000 }, () => {
  const { names, errors } = entry()
  expect(errors).toEqual([])
  expect([...names].sort()).toEqual([...PUBLIC].sort())
  expect(CLIENT_API_VERSION).toBe(10)
})

it('exports exactly the HTTP API from ./http', { timeout: 60_000 }, () => {
  expect([...entry().http].sort()).toEqual([...HTTP].sort())
})

it('exports exactly the transcript model from ./transcript', { timeout: 60_000 }, () => {
  expect([...entry().transcript].sort()).toEqual([...TRANSCRIPT].sort())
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
