// A chat the person disconnects and connects again in one run of the program: the copy on this computer
// ended with the first session, and every later message was missing from it after a restart.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))

import { ConnectionManager } from './kaminide-tab'

const A = '00000000-0000-4000-8000-0000000000ab'
const row = (n: number) => ({ uuid: `u${n}`, type: 'user', message: { content: `message ${n}` }, _pos: n * 100, _posEnd: n * 100 + 100 })
let cache = ''
let tab: ConnectionManager

beforeEach(async () => {
  cache = await mkdtemp(path.join(tmpdir(), 'bridge-mirror-again-'))
  vi.stubEnv('KAMIN_CACHE_DIR', cache)
})
afterEach(async () => {
  const { mirror } = (tab as any).session.history
  tab.dispose()
  await mirror?.close()
  vi.unstubAllEnvs()
  await rm(cache, { recursive: true, force: true })
})

/** A session of the chat on a socket of its own. */
function session(id: string) {
  const heard: Record<string, (raw: string) => void> = {}
  const internal = (tab as any).session
  internal.link.adopt({ readyState: 1, bufferedAmount: 0, send: vi.fn(), removeAllListeners: vi.fn(), close: vi.fn(), on: (event: string, hear: (raw: string) => void) => { heard[event] = hear } })
  internal.dispatchMessage({ type: 'session:created', sessionId: id, sessionEndProtocol: 1 })
  internal.dispatchMessage({ type: 'session:conversation-id', sessionId: id, conversationId: A, revision: 1 })
  const say = (msg: object) => internal.dispatchMessage({ sessionId: id, conversationId: A, revision: 1, ...msg })
  return { say, heard, late: (msg: object) => heard.message!(JSON.stringify(msg)) }
}
const copy = async () => {
  await (tab as any).session.history.mirror?.queue
  return (await readFile(path.join(cache, 'transcripts', `${A}.jsonl`), 'utf8')).trim().split('\n').map((line) => JSON.parse(line).uuid)
}
const open = () => {
  tab = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as never, { isDestroyed: () => false, webContents: { send: vi.fn() } } as never, 'tab', A)
}

it('keeps the messages of the second session', async () => {
  open()
  const first = session('one')
  first.say({ type: 'jsonl:entries', entries: [row(0)], replay: true })
  first.say({ type: 'jsonl:status', status: 'watching', replayComplete: true, fileHead: 'head' })
  expect(await copy()).toEqual(['u0'])
  tab.disconnect({ endSession: true })
  first.late({ type: 'session:closed' })
  const second = session('two')
  second.say({ type: 'jsonl:status', status: 'watching', replayComplete: true, fileHead: 'head' })
  second.say({ type: 'jsonl:entries', entries: [row(1)] })
  expect(await copy()).toEqual(['u0', 'u1'])
})

it('keeps them when the first session ends after the second began', async () => {
  open()
  const first = session('one')
  first.say({ type: 'jsonl:entries', entries: [row(0)], replay: true })
  first.say({ type: 'jsonl:status', status: 'watching', replayComplete: true, fileHead: 'head' })
  expect(await copy()).toEqual(['u0'])
  tab.disconnect({ endSession: true })
  const second = session('two')
  second.say({ type: 'jsonl:status', status: 'watching', replayComplete: true, fileHead: 'head' })
  first.late({ type: 'session:closed' })
  second.say({ type: 'jsonl:entries', entries: [row(1)] })
  expect(await copy()).toEqual(['u0', 'u1'])
})
