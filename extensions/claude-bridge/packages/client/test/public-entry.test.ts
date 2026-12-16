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
  'ActionRefusal',
  'BridgeSession',
  'BridgeSessionOptions',
  'CHANGED_WARNING',
  'CLIENT_API_VERSION',
  'CLOSED_WARNING',
  'HOLD_WARNING',
  'HistoryAnswer',
  'HistoryPage',
  'HistoryStatus',
  'INVALID_TOKEN_NOTICE',
  'NOT_FOUND_NOTICE',
  'RECONNECTING_REFUSAL',
  'RETURNED_BY_ESCAPE',
  'SegmentIndex',
  'SessionConversation',
  'SessionHistory',
  'SessionRefusal',
  'SessionSocket',
  'SessionState',
  'SessionStatus',
  'SocketFactory',
  'SocketListener',
  'SubmissionUpdate',
  'ToolCallContext',
  'ToolCallHandler',
  'UNREADABLE_REFUSAL',
  'Unsubscribe',
  'WebSocketConstructor',
  'WebSocketLike',
  'webSocketFactory',
  'webSocketPort',
]

// One program for both checks: building it takes seconds on a loaded machine.
let built: { names: string[]; local: string[]; errors: string[] } | undefined
function entry() {
  return (built ??= program())
}

function program() {
  const config = ts.readConfigFile(path.join(root, 'tsconfig.json'), ts.sys.readFile).config
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, root)
  const program = ts.createProgram([path.join(root, 'index.ts'), path.join(root, 'runtime.d.ts')], { ...options, noEmit: true })
  const file = program.getSourceFile(path.join(root, 'index.ts'))!
  const checker = program.getTypeChecker()
  const names = checker.getExportsOfModule(checker.getSymbolAtLocation(file)!).map((s) => s.name)
  const local = program
    .getSourceFiles()
    .map((f) => path.relative(root, f.fileName).replaceAll('\\', '/'))
    .filter((f) => !f.startsWith('..') && !f.includes('node_modules'))
  return { names, local, errors: ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')) }
}

it('exports exactly the public contract, version 2', { timeout: 60_000 }, () => {
  const { names, errors } = entry()
  expect(errors).toEqual([])
  expect([...names].sort()).toEqual([...PUBLIC].sort())
  expect(CLIENT_API_VERSION).toBe(4)
})

it('keeps host and Node modules out of the public import graph', { timeout: 60_000 }, () => {
  const { local } = entry()
  expect(local).toContain('session/bridge-session.ts')
  expect(local.filter((f) => /^(host|node)\b|^host\.ts$|^node\.ts$/.test(f))).toEqual([])
})
