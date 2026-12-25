// The host's copy of a transcript is bounded in bytes, per chat and for all
// chats together. Nothing read from it may lose what the trim let go.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { heldTranscript, TRANSCRIPT_MEMORY } from '@kamin/bridge-client/host/chat-history-memory'
import { transcriptStorage, useTranscriptStorage } from '@kamin/bridge-client/host/transcript-storage'
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))
import { ConnectionManager } from './kaminide-tab'

const KB = 1024
const limits = { ...TRANSCRIPT_MEMORY }
const storage = transcriptStorage()
let dir: string
const open: ConnectionManager[] = []

function chat(id = 'c1', onDisk = true) {
  const send = vi.fn()
  const manager = new ConnectionManager({ serverUrl: 'ws://synthetic.invalid', token: 'synthetic' },
    { isDestroyed: () => false, webContents: { send } } as any, `tab-${id}`, id)
  open.push(manager)
  const history = (manager as any).session.history
  const dispatch = (frame: unknown) => (manager as any).session.dispatchMessage(frame)
  const push = (entries: unknown[], replay = false) => dispatch({ type: 'jsonl:entries', entries, ...(replay ? { replay } : {}) })
  const finish = () => dispatch({ type: 'jsonl:status', status: 'watching', replayComplete: true, fileHead: `head-${id}` })
  if (onDisk) finish()
  return { manager, history, push, finish, send }
}
const settled = async (history: any) => {
  await vi.waitFor(() => expect(history.shrinking).toBeUndefined())
  await history.mirror?.queue
}
const POS = 2 * KB
const row = (n: number, type: string, content: unknown[], extra = {}) =>
  ({ type, uuid: `r${n}`, _pos: n * POS, _posEnd: (n + 1) * POS, message: { id: `m${n}`, role: type, content }, ...extra })
/** Call n and its answer, about 1.5 KB. */
const step = (n: number, name = 'Read', input: unknown = {}) => [
  row(n, 'assistant', [{ type: 'tool_use', id: `t${n}`, name, input }], { message: { id: `m${n}`, role: 'assistant', model: 'model-x', content: [{ type: 'tool_use', id: `t${n}`, name, input }] } }),
  row(n + 1, 'user', [{ type: 'tool_result', tool_use_id: `t${n}`, content: `${n} ${'x'.repeat(KB)}` }]),
]
const steps = (from: number, count: number) => Array.from({ length: count }, (_, i) => step(from + i * 2)).flat()
const onDisk = (id = 'c1') => fs.readFileSync(path.join(dir, 'transcripts', `${id}.jsonl`), 'utf8').trim().split('\n').map((line) => JSON.parse(line).uuid)

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-memory-'))
  useTranscriptStorage({ ...storage, cacheDirectory: () => dir })
  Object.assign(TRANSCRIPT_MEMORY, { chat: 64 * KB, total: 256 * KB, tail: 8 * KB })
})
afterEach(async () => {
  for (const manager of open.splice(0)) {
    const { mirror } = (manager as any).session.history
    manager.dispose()
    await mirror?.close()
  }
  expect(heldTranscript()).toBe(0)
  Object.assign(TRANSCRIPT_MEMORY, limits)
  useTranscriptStorage(storage)
  fs.rmSync(dir, { recursive: true, force: true })
})

it('holds a long live chat within its share while the disk copy stays whole', async () => {
  const { manager, history, push } = chat()
  const all = steps(0, 300)
  for (let i = 0; i < all.length; i += 20) { push(all.slice(i, i + 20)); await settled(history) }
  expect(heldTranscript(history)).toBeLessThanOrEqual(72 * KB)
  expect(onDisk()).toEqual(all.map((r) => r.uuid))
  // The view opens with the newest rows and pages up from the disk copy.
  const shown = manager.getChatEntries(4500)
  expect(shown).toEqual(history.cachedJsonlEntries)
  expect(shown).toEqual(all.slice(-shown.length))
  const { _pos } = shown[0]
  expect((await history.mirror.readRange(_pos, 3)).map((r: any) => r.uuid)).toEqual(all.slice(-shown.length - 3, -shown.length).map((r) => r.uuid))
})

it('keeps the todo list, the model and the tool calls whose records went', async () => {
  const { manager, history, push } = chat()
  push([...step(0, 'TodoWrite', { todos: [{ content: 'Ship it', status: 'in_progress', activeForm: 'Shipping' }] }), ...step(2, 'Grep')])
  for (let n = 4; n < 304; n += 20) { push(steps(n, 10)); await settled(history) }
  push([row(400, 'user', [{ type: 'text', text: 'y'.repeat(90 * KB) }])])
  await settled(history)
  expect(history.cachedJsonlEntries.some((r: any) => r.uuid === 'r2')).toBe(false)
  expect((manager as any).session.todos.json).toContain('Ship it')
  expect(manager.getLastModel()).toBe('model-x')
  expect(manager.toolUsageEntries('Grep')).toEqual([])
  expect((await manager.toolUsageHistory('Grep')).map((r: any) => r.uuid)).toEqual(['r2', 'r3'])
  const reads = await manager.toolUsageHistory('Read', 60) as any[]
  expect(reads.map((r) => r.uuid)).toEqual(Array.from({ length: 120 }, (_, i) => `r${184 + i}`))
})

it('finds the answer of a call read back on another page', async () => {
  const { manager, history, push } = chat()
  const [slow] = step(0, 'Slow')
  push([slow, ...steps(2, 294), row(590, 'user', [{ type: 'tool_result', tool_use_id: 't0', content: 'done' }]), ...steps(592, 60)])
  await settled(history)
  expect((await manager.toolUsageHistory('Slow')).map((r: any) => r.uuid)).toEqual(['r0', 'r590'])
})

it('gives a reloaded page the lists and agents of the whole chat after their records went', async () => {
  const { manager, history, push, send } = chat()
  const index = { boundaries: [], counts: [1], lists: { rows: [{ type: 'assistant' }], end: POS }, agentRows: [{}], childAgents: [] }
  push(step(0, 'TodoWrite', { todos: [{ content: 'Ship it', status: 'pending', activeForm: 'Shipping' }] }))
  const status = (segmentIndex: unknown) => (manager as any).session.dispatchMessage({ type: 'jsonl:status', status: 'watching', segmentIndex })
  status(index)
  for (let n = 4; n < 304; n += 20) { push(steps(n, 10)); await settled(history) }
  status({ boundaries: [], counts: [300] })
  expect(manager.getChatEntries().some((r) => r.uuid === 'r0')).toBe(false)
  send.mockClear()
  manager.loadBoundaries()
  expect(send).toHaveBeenCalledWith('jsonl:boundaries-result', 'tab-c1', { ...index, counts: [300] })
})

it('replaces the kept todo list with a later one', async () => {
  const { manager, history, push } = chat()
  push(step(0, 'TodoWrite', { todos: [{ content: 'First', status: 'pending', activeForm: 'First' }] }))
  push(steps(2, 100))
  await settled(history)
  expect((manager as any).session.todos.json).toContain('First')
  push(step(300, 'TodoWrite', { todos: [{ content: 'Second', status: 'pending', activeForm: 'Second' }] }))
  expect((manager as any).session.todos.json).toContain('Second')
})

it.each([false, true])('writes a long replay to disk before letting any of it go, newest first %s', async (newestFirst) => {
  const { history, push, finish } = chat('c1', false)
  const all = steps(0, 200)
  const batches = Array.from({ length: 20 }, (_, i) => all.slice(i * 20, (i + 1) * 20))
  for (const batch of newestFirst ? batches.reverse() : batches) push(batch, true)
  expect(history.cachedJsonlEntries).toHaveLength(all.length)
  finish()
  await settled(history)
  expect(heldTranscript(history)).toBeLessThanOrEqual(72 * KB)
  expect(onDisk()).toEqual(all.map((r) => r.uuid))
  expect(await history.getMirrorCursor()).toMatchObject({ pos: all.at(-1)!._posEnd, lastUuid: all.at(-1)!.uuid })
})

it('catches up a copy that stopped behind a slow disk before letting records go', async () => {
  const { history, push } = chat()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  await history.mirror.queue
  history.mirror.maxPendingBytes = 4 * KB
  const all = steps(0, 60)
  push(all.slice(0, 2))
  await history.mirror.queue
  push(all.slice(2, 40))
  expect(history.mirror.status().state).toBe('behind')
  push(all.slice(40))
  await settled(history)
  expect(history.trimmed).toBe(true)
  expect(onDisk()).toEqual(all.map((r) => r.uuid))
})

it('stays within its share without a disk copy', async () => {
  useTranscriptStorage({ ...storage, cacheDirectory: () => undefined })
  const { manager, history, push } = chat()
  push(steps(0, 200))
  await settled(history)
  expect(history.mirror).toBeNull()
  expect(heldTranscript(history)).toBeLessThanOrEqual(72 * KB)
  expect((await manager.toolUsageHistory('Read')).length).toBeGreaterThan(0)
})

it('takes from the chats heard from least recently when all of them hold too much', async () => {
  const chats = Array.from({ length: 10 }, (_, i) => chat(`c${i}`))
  for (const { push, history } of chats) { push(steps(0, 40)); await settled(history) }
  for (const { history } of chats) await settled(history)
  expect(heldTranscript()).toBeLessThanOrEqual(288 * KB)
  const held = chats.map(({ history }) => heldTranscript(history))
  expect(held[0]).toBeLessThanOrEqual(8 * KB)
  expect(held[0]).toBeGreaterThan(0)
  expect(held[9]).toBeGreaterThan(40 * KB)
  // Each still opens with its newest rows.
  for (const { manager } of chats) expect(manager.getChatEntries(2).map((r) => r.uuid)).toEqual(['r78', 'r79'])
})

it('lets bookkeeping records go before any the chat shows', async () => {
  const { manager, history, push } = chat()
  const talk = steps(0, 10)
  push(talk)
  push(Array.from({ length: 100 }, (_, i) => ({ type: 'api-request-blob', _pos: (30 + i) * POS, _posEnd: (31 + i) * POS, body: 'z'.repeat(KB) })))
  await settled(history)
  expect(manager.getChatEntries()).toEqual(talk)
  expect(heldTranscript(history)).toBeLessThanOrEqual(72 * KB)
})