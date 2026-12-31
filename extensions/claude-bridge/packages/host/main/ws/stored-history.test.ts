// A disconnected chat reads its history from the server and stays disconnected
// (packages/client/host/stored-history.ts): what its page is told, and when.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))

import { SessionTab, TabHooks, type SessionTabPorts } from '@kamin/bridge-client/host'
import { consoleTail } from '../../console-tail'
import { kaminTabPorts } from './kaminide-tab'

const A = '00000000-0000-4000-8000-0000000000ac'
const row = (n: number) => ({ uuid: `u${n}`, type: 'user', message: { content: `message ${n}` }, _pos: n * 100, _posEnd: n * 100 + 100 })
const stopped = { uuid: 'stop', type: 'system', subtype: 'turn_interrupted', parentUuid: 'u3', content: 'The chat was closed.' }
const whole = [
  { type: 'jsonl:entries', entries: [row(0), row(1), row(2), row(3), stopped], replay: true },
  { type: 'jsonl:status', status: 'watching', replayComplete: true, fileHead: 'head' },
]

let cache = ''
let tab: SessionTab<never>
beforeEach(async () => {
  cache = await mkdtemp(path.join(tmpdir(), 'bridge-stored-'))
  vi.stubEnv('KAMIN_CACHE_DIR', cache)
})
afterEach(async () => {
  const { mirror } = (tab as any).session.history
  tab.dispose()
  await mirror?.close()
  vi.unstubAllEnvs()
  vi.useRealTimers()
  await rm(cache, { recursive: true, force: true })
})

/** What this computer kept of the chat: its first two messages. */
async function keptCopy() {
  const dir = path.join(cache, 'transcripts')
  await mkdir(dir, { recursive: true })
  const text = [row(0), row(1)].map((r) => JSON.stringify(r)).join('\n') + '\n'
  await writeFile(path.join(dir, `${A}.jsonl`), text)
  await writeFile(path.join(dir, `${A}.cursor.json`), JSON.stringify({ v: 3, head: 'head', pos: 200, lastUuid: 'u1', lastPos: 100, size: Buffer.byteLength(text) }))
}

type Listener = Parameters<SessionTabPorts['socket']>[1]
function chat({ manual = true } = {}) {
  const page: any[][] = []
  const sockets: { hear: Listener; sent: any[]; closed: boolean; readyState: number }[] = []
  const socket = (_url: string, hear: Listener) => {
    const made = { hear, sent: [] as any[], closed: false, readyState: 1, bufferedAmount: 0, pause() {}, resume() {}, on() {}, removeAllListeners() {},
      send: (frame: string) => void made.sent.push(JSON.parse(frame)), close: () => { made.closed = true; made.readyState = 3 } }
    sockets.push(made)
    return made as never
  }
  const hooks = new TabHooks<SessionTab<never>>()
  hooks.staysDisconnected = () => manual
  tab = new SessionTab<never>({ serverUrl: 'http://synthetic', token: 'synthetic' } as never,
    { isDestroyed: () => false, webContents: { send: (...event: any[]) => void page.push(event) } } as never,
    'tab', { ...kaminTabPorts, socket } as never, A, undefined, undefined, hooks)
  /** The page asks for the chat, as it does on its load. */
  const open = async () => {
    const painted = await tab.replayFromMirror()
    tab.replayJsonlToRenderer({ mirrorPainted: painted > 0 })
  }
  const answer = (at: number, frames: object[] = whole) => frames.forEach((frame) => sockets[at]!.hear.message(JSON.stringify(frame)))
  const asked = (at = 0) => vi.waitFor(() => { expect(sockets.length).toBeGreaterThan(at); if (!sockets[at]!.sent.length) sockets[at]!.hear.open() })
  /** Each delivery of rows, by the names of its rows. */
  const drawn = () => page.filter(([channel]) => channel === 'jsonl-entries').map(([, , rows]) => rows.map((r: any) => r.uuid))
  const said = () => page.filter(([channel]) => channel === 'jsonl-status').map(([, , status]) => status)
  return { page, sockets, open, answer, asked, drawn, said }
}

it('is shown once and whole when the server answers at once', async () => {
  await keptCopy()
  const f = chat()
  const opening = f.open()
  await f.asked()
  expect(f.sockets[0]!.sent).toEqual([{ type: 'history:read', wire: expect.any(Number), token: 'synthetic', conversationId: A,
    history: { mode: 'paged', pageProof: expect.objectContaining({ head: 'head', pos: 200 }) } }])
  expect(f.drawn()).toEqual([])
  f.answer(0)
  await opening
  await vi.waitFor(() => expect(f.drawn()).toEqual([['u0', 'u1', 'u2', 'u3', 'stop']]))
  expect(f.said().at(-1)).toMatchObject({ replayComplete: true })
  expect(f.said().some((s) => s.historyPartial || s.historyOffline)).toBe(false)
  expect(tab.getState().status).toBe('disconnected')
  // The next showing has it in memory.
  await f.open()
  expect(f.sockets).toHaveLength(1)
})

it.each(['first', 'second'])('gives the console panel the same rows when it asks %s', async (turn) => {
  await keptCopy()
  const f = chat()
  const heard: any[] = []
  const panel = () => consoleTail({ activeSwitch: () => ({ tabId: 'tab' }), getConnection: () => tab } as never, 'tab', ({ args }) => void heard.push(args[1]))
  if (turn === 'first') panel()
  const opening = f.open()
  if (turn === 'second') panel()
  await f.asked()
  f.answer(0)
  await opening
  await vi.waitFor(() => expect(heard.map((rows) => rows.map((r: any) => r.uuid))).toEqual([['u0', 'u1', 'u2', 'u3', 'stop']]))
})

it('shows the local copy when the server is slow, and adds the rest', async () => {
  await keptCopy()
  const f = chat()
  await f.open()
  expect(f.drawn()).toEqual([['u0', 'u1']])
  expect(f.said()).toEqual([])
  await f.asked()
  f.answer(0)
  await vi.waitFor(() => expect(f.drawn().at(-1)).toEqual(['u0', 'u1', 'u2', 'u3', 'stop']))
  expect(f.said().at(-1)).toMatchObject({ replayComplete: true })
})

it('says that the copy may not be whole when the server is out of reach, and asks again on request', async () => {
  await keptCopy()
  const f = chat()
  const opening = f.open()
  await f.asked()
  f.sockets[0]!.hear.close(1006, '')
  await opening
  expect(f.drawn()).toEqual([['u0', 'u1']])
  expect(f.said()).toEqual([{ status: 'offline', historyOffline: true, historyPartial: 'unread' }])
  const again = f.open()
  await f.asked(1)
  expect(f.said().at(-1)).toMatchObject({ historyPartial: 'reading' })
  await again
  f.answer(1)
  expect(f.said().at(-1)).toMatchObject({ replayComplete: true })
  expect(f.said().at(-1)).not.toHaveProperty('historyPartial')
})

it('a server that does not know the request is one out of reach', async () => {
  await keptCopy()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const f = chat()
  const opening = f.open()
  while (!f.sockets.length) await new Promise((resolve) => setImmediate(resolve))
  f.sockets[0]!.hear.open()
  await vi.advanceTimersByTimeAsync(700)
  await opening
  expect(f.said()).toEqual([])
  await vi.advanceTimersByTimeAsync(8000)
  expect(f.said()).toEqual([{ status: 'offline', historyOffline: true, historyPartial: 'unread' }])
  expect(f.sockets[0]!.closed).toBe(true)
})

it('without a local copy the page waits for the server, and is told when it does not answer', async () => {
  const f = chat()
  const opening = f.open()
  await f.asked()
  await new Promise((resolve) => setTimeout(resolve, 900))
  expect(f.page.filter(([channel]) => channel.startsWith('jsonl'))).toEqual([])
  f.sockets[0]!.hear.close(1006, '')
  await opening
  expect(f.said()).toEqual([{ status: 'offline', historyOffline: true, historyPartial: 'unread' }])
})

it('asks the pages before the local copy on the same socket', async () => {
  const f = chat()
  const opening = f.open()
  await f.asked()
  f.answer(0, [{ type: 'jsonl:entries', entries: [row(5)], replay: true }, whole[1]!])
  await opening
  void tab.loadOlderPage(500, 100)
  await vi.waitFor(() => expect(f.sockets[0]!.sent.at(-1)).toMatchObject({ type: 'jsonl:segment-request', beforePos: 500 }))
  f.answer(0, [{ type: 'jsonl:segment-response', fromTs: '', toTs: '', records: [row(4)], beforePos: 500, nextPos: 400, bytesRead: 100 }])
  expect(f.page.at(-1)).toMatchObject(['jsonl:older-page', 'tab', { records: [{ uuid: 'u4' }] }])
})

it('leaves the reading when the chat connects, and no other chat reads so', async () => {
  await keptCopy()
  const f = chat()
  const opening = f.open()
  await f.asked()
  tab.connect()
  expect(f.sockets[0]!.closed).toBe(true)
  f.answer(0)
  await opening
  expect(f.drawn()).toEqual([['u0', 'u1']])
  tab.disconnect()
  await (tab as any).session.history.mirror?.close()
  const other = chat({ manual: false })
  await other.open()
  expect(other.sockets).toEqual([])
})
