import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

// A chat reopened from its local copy, after the server sent only what came
// after that copy: the bookkeeping rows a CLI writes when another client
// resumed the conversation (cost-state). Memory then holds rows, but none the
// chat shows, and a reload painted an empty chat.

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn(() => new Promise(() => {})) } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))

import { ConnectionManager } from './kaminide-tab'
import type { ConnectionConfig } from '../../shared/types'
import type { BrowserWindow } from '@kaminide/host-compat'

const A = '00000000-0000-4000-8000-0000000000aa'
const stamp = { sessionId: 'live', conversationId: A, revision: 1 }
const chat = (uuid: string, pos: number) =>
  ({ uuid, type: uuid.startsWith('u') ? 'user' : 'assistant', message: { content: uuid }, _pos: pos, _posEnd: pos + 100 })

let cache = ''
const managers: ConnectionManager[] = []

beforeEach(async () => {
  cache = await mkdtemp(path.join(tmpdir(), 'bridge-mirror-paint-'))
  vi.stubEnv('KAMIN_CACHE_DIR', cache)
  // The local copy: four chat rows, ending at byte 400 of the transcript.
  const dir = path.join(cache, 'transcripts')
  await mkdir(dir, { recursive: true })
  const rows = [chat('u1', 0), chat('a1', 100), chat('u2', 200), chat('a2', 300)]
  const text = rows.map((r) => JSON.stringify(r)).join('\n') + '\n'
  await writeFile(path.join(dir, `${A}.jsonl`), text)
  await writeFile(path.join(dir, `${A}.cursor.json`),
    JSON.stringify({ v: 3, head: 'head', pos: 400, lastUuid: 'a2', lastPos: 300, size: Buffer.byteLength(text) }))
})
afterEach(async () => {
  for (const m of managers.splice(0)) {
    const mirror = (m as any).session.history.mirror
    m.disconnect({ endSession: true })
    await mirror?.queue
    await mirror?.close()
  }
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(cache, { recursive: true, force: true })
})

function reattached() {
  const m = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as ConnectionConfig,
    { isDestroyed: () => false, webContents: { send: vi.fn() } } as unknown as BrowserWindow, 'tab', A)
  managers.push(m)
  const internal = m as any
  internal.session.link.adopt({ readyState: 1, bufferedAmount: 0, send: vi.fn(), removeAllListeners: vi.fn(), on: vi.fn(), close: vi.fn(), terminate: vi.fn() })
  internal.session.dispatchMessage({ type: 'session:created', sessionId: 'live', reattached: true })
  internal.session.dispatchMessage({ type: 'session:conversation-id', ...stamp })
  return { m, internal }
}

it('five simultaneous views read and parse one tail, then release it', async () => {
  const { m } = reattached()
  const opens = vi.spyOn(fsp, 'open')
  const views = Array.from({ length: 5 }, () => vi.fn())
  expect(await Promise.all(views.map(to => m.replayFromMirror(200, to)))).toEqual([4, 4, 4, 4, 4])
  for (const view of views) expect(view).toHaveBeenCalledTimes(1)
  expect(opens.mock.calls.filter(([name]) => String(name).endsWith(A + '.jsonl'))).toHaveLength(1)
  await m.replayFromMirror(200, vi.fn())
  expect(opens.mock.calls.filter(([name]) => String(name).endsWith(A + '.jsonl'))).toHaveLength(2)
})

it('never consults a replacement mirror after reading the old cursor', async () => {
  const { m, internal } = reattached()
  await m.getMirrorCursor()
  const first = internal.session.history.mirror
  const to = vi.fn()
  const replay = m.replayFromMirror(200, to)
  const replacement = { readTail: vi.fn(async () => [chat('other', 0)]) }
  internal.session.history.mirror = replacement
  try {
    expect(await replay).toBe(0)
    expect(replacement.readTail).not.toHaveBeenCalled()
    expect(to).not.toHaveBeenCalled()
  } finally { internal.session.history.mirror = first }
})

it('drops both paint and delivery history if the mirror changes during a read', async () => {
  const { m, internal } = reattached()
  await m.getMirrorCursor()
  const first = internal.session.history.mirror
  const to = vi.fn()
  let finish!: (rows: unknown[]) => void
  const pending = new Promise<unknown[]>(resolve => { finish = resolve })
  vi.spyOn(first, 'readTail').mockReturnValue(pending)
  vi.spyOn(first, 'readSince').mockReturnValue(pending)
  const paint = m.replayFromMirror(200, to)
  const delivery = m.readMessagesSince(0)
  await Promise.resolve()
  expect(first.readTail).toHaveBeenCalledOnce()
  expect(first.readSince).toHaveBeenCalledOnce()
  internal.session.history.mirror = null
  try {
    finish([chat('stale', 0)])
    expect(await paint).toBe(0)
    expect(await delivery).toEqual([])
    expect(to).not.toHaveBeenCalled()
  } finally { internal.session.history.mirror = first }
})

it('separates filters, limits and writes and retries a rejected scan', async () => {
  const { m, internal } = reattached()
  await m.getMirrorCursor()
  const mirror = internal.session.history.mirror
  const keep = vi.fn(() => true)
  const read = (n = 4) => mirror.readTail(n, keep)
  const [all, last, none] = await Promise.all([read(), read(1), mirror.readTail(4, () => false)])
  expect([all.length, last.length, none.length]).toEqual([4, 1, 0])
  keep.mockImplementationOnce(() => { throw new Error('filter failed') })
  const failed = await Promise.allSettled([read(), read()])
  expect(failed.map(result => result.status)).toEqual(['rejected', 'rejected'])
  expect(await read()).toHaveLength(4)
  const opens = vi.spyOn(fsp, 'open')
  const before = read()
  const writing = mirror.append([chat('u3', 400)], 'head')
  const during = read()
  await Promise.all([before, writing, during])
  expect(opens.mock.calls.filter(([name]) => String(name).endsWith(A + '.jsonl'))).toHaveLength(2)
  expect((await read()).at(-1)?.uuid).toBe('u3')
})

it('discards an old tail if compaction resets the file during the scan', async () => {
  const { m, internal } = reattached()
  await m.getMirrorCursor()
  const mirror = internal.session.history.mirror
  const pending = mirror.readTail(4, () => true)
  await mirror.reset()
  expect(await pending).toEqual([])
  expect(await mirror.readCursor()).toBeNull()
})

async function reload(m: ConnectionManager): Promise<string[]> {
  const sent: string[] = []
  const to = (channel: string, _tab: unknown, rows?: unknown) => {
    if (channel === 'jsonl-entries') for (const row of rows as Array<{ uuid?: string }>) sent.push(row.uuid ?? '?')
  }
  const painted = await m.replayFromMirror(undefined, to as never)
  m.replayJsonlToRenderer({ mirrorPainted: painted > 0, to: to as never })
  await new Promise((resolve) => setTimeout(resolve, 20))
  return sent
}

it('a reload after a delta of bookkeeping rows paints the chat from its local copy', async () => {
  const { m, internal } = reattached()
  internal.session.dispatchMessage({ type: 'jsonl:entries', entries: [{ type: 'cost-state', uuid: 'c1', _pos: 400, _posEnd: 480 }], ...stamp })
  internal.session.dispatchMessage({ type: 'jsonl:status', status: 'watching', replayComplete: true, fileHead: 'head', fileSize: 480, ...stamp })
  expect(await reload(m)).toEqual(['u1', 'a1', 'u2', 'a2'])
})

it('counts chat rows before trimming a persisted bookkeeping tail and restores its confirmed list', async () => {
  const { m, internal } = reattached()
  const rows = [
    { ...chat('a3', 400), message: { content: [{ type: 'tool_use', name: 'TodoWrite', id: 't',
      input: { todos: [{ content: 'from disk', status: 'pending' }] } }] } },
    { ...chat('u4', 500), message: { content: [{ type: 'tool_result', tool_use_id: 't' }] } },
    { type: 'cost-state', uuid: 'cost', _pos: 600, _posEnd: 700 },
  ]
  await m.getMirrorCursor()
  await internal.session.history.mirror.append(rows, 'head')
  const sent: string[] = []
  await m.replayFromMirror(2, (_, _tab, entries) => {
    for (const row of entries as { uuid: string }[]) sent.push(row.uuid)
  })
  expect(sent).toEqual(['a3', 'u4'])
  expect(internal.session.tools.callContext().todos.json).toContain('from disk')
})

it('new chat rows after the local copy come on top of it, not instead of it', async () => {
  const { m, internal } = reattached()
  internal.session.dispatchMessage({ type: 'jsonl:entries', entries: [chat('u3', 400)], ...stamp })
  internal.session.dispatchMessage({ type: 'jsonl:status', status: 'watching', replayComplete: true, fileHead: 'head', fileSize: 500, ...stamp })
  const sent = await reload(m)
  expect(sent.slice(0, 4)).toEqual(['u1', 'a1', 'u2', 'a2'])
  expect(sent).toContain('u3')
})


// The copy takes the rows of the server's part as they come. It ends behind them
// then, and a page that asked later got those rows alone, one of 76.
it.each([
  ['a prompt', chat('u3', 400)],
  ['a row that only the permissions list reads', { uuid: 'mode', type: 'permission-mode', _pos: 400, _posEnd: 500 }],
])('a page that asks after the local copy took %s still gets what the copy had before', async (_, row) => {
  const { m, internal } = reattached()
  const live = vi.fn()
  ;(internal.session.history.window.webContents as { send: unknown }).send = live
  await m.getMirrorCursor()
  internal.session.dispatchMessage({ type: 'jsonl:entries', entries: [row], replay: true, ...stamp })
  const end = { type: 'jsonl:status', status: 'watching', replayComplete: true, fileHead: 'head', fileSize: 500, ...stamp }
  internal.session.dispatchMessage(end)
  await internal.session.history.mirror.queue
  expect((await m.getMirrorCursor())!.pos).toBe(500)
  const sent = await reload(m)
  expect(sent.slice(0, 4)).toEqual(['u1', 'a1', 'u2', 'a2'])
  expect(sent).toContain(row.uuid)
  // The server's part alone is not the chat, also when its end is said again.
  live.mockClear()
  internal.session.dispatchMessage(end)
  expect(live.mock.calls.flat().filter((arg: any) => arg?.copyEnd !== undefined)).toEqual([expect.objectContaining({ copyEnd: 400 })])
  // Emptied memory has none of it, whatever was added to the copy before.
  internal.session.history.clearJsonlCache()
  expect(await reload(m)).toEqual(['u1', 'a1', 'u2', 'a2', row.uuid])
})

it('paints the chat also after the local copy took in what the server added', async () => {
  const { m, internal } = reattached()
  await m.getMirrorCursor()
  internal.session.dispatchMessage({ type: 'jsonl:entries', entries: [chat('u3', 400)], replay: true, ...stamp })
  internal.session.dispatchMessage({ type: 'jsonl:status', status: 'watching', replayComplete: true, fileHead: 'head', fileSize: 500, ...stamp })
  const { mirror } = internal.session.history
  await mirror.queue
  expect(mirror.end).toBe(500)
  expect(await reload(m)).toEqual(['u1', 'a1', 'u2', 'a2', 'u3', 'u3'])
  // A reconnection asks from the new end; memory still lacks the rows before the old one.
  await m.getMirrorCursor()
  expect((await reload(m)).slice(0, 4)).toEqual(['u1', 'a1', 'u2', 'a2'])
})

it('does not read the copy when memory has as many rows as it would give', async () => {
  const { m, internal } = reattached()
  await m.getMirrorCursor()
  const rows = Array.from({ length: 200 }, (_, i) => chat(`u${String(i + 3)}`, 400 + i * 100))
  internal.session.dispatchMessage({ type: 'jsonl:entries', entries: rows, replay: true, ...stamp })
  expect(await m.replayFromMirror(undefined, () => {})).toBe(0)
})


it('says with the end of the server\'s part that the local copy is still to come', async () => {
  const { m, internal } = reattached()
  const live = vi.fn()
  ;(internal.session.history.window.webContents as { send: unknown }).send = live
  const ends = () => live.mock.calls.map(call => call.find((arg: any) => arg?.replayComplete)).filter(Boolean)
  const end = { type: 'jsonl:status', status: 'watching', replayComplete: true, fileHead: 'head', fileSize: 400, ...stamp }
  await m.getMirrorCursor()
  const painted = m.replayFromMirror(undefined, vi.fn())
  internal.session.dispatchMessage(end)
  expect(ends()).toEqual([expect.objectContaining({ copyEnd: 400 })])
  expect(await painted).toBe(4)
  // The answer to the page's request ends the history for good.
  const to = vi.fn()
  m.replayJsonlToRenderer({ mirrorPainted: true, to: to as never })
  const last = to.mock.calls.filter(([channel]) => channel === 'jsonl-status').at(-1)![2]
  expect(last).toMatchObject({ replayComplete: true })
  expect(last).not.toHaveProperty('copyEnd')
  // Once memory reaches into the copy, the end is the end.
  internal.session.dispatchMessage({ type: 'jsonl:entries', entries: [chat('a2', 300)], ...stamp })
  internal.session.dispatchMessage(end)
  expect(ends().at(-1)).not.toHaveProperty('copyEnd')
})

it('says before the rows of the server\'s part where the local copy ends', async () => {
  const { m, internal } = reattached()
  const live = vi.fn()
  ;(internal.session.history.window.webContents as { send: unknown }).send = live
  const told = () => live.mock.calls.flatMap(call => call.filter((arg: any) => arg?.copyEnd !== undefined))
  await m.getMirrorCursor()
  const part = { type: 'jsonl:entries', entries: [chat('u3', 400)], ...stamp }
  internal.session.dispatchMessage({ ...part, replay: true })
  expect(told()).toEqual([{ status: 'watching', copyEnd: 400 }])
  internal.session.dispatchMessage(part)
  expect(told()).toHaveLength(1)
})

it('does not promise rows of a local copy that has none of the chat', async () => {
  const { m, internal } = reattached()
  await m.getMirrorCursor()
  const { mirror } = internal.session.history
  vi.spyOn(mirror, 'readTail').mockResolvedValue([])
  const live = vi.fn()
  ;(internal.session.history.window.webContents as { send: unknown }).send = live
  expect(await m.replayFromMirror(undefined, vi.fn())).toBe(0)
  internal.session.dispatchMessage({ type: 'jsonl:entries', entries: [chat('u3', 400)], replay: true, ...stamp })
  internal.session.dispatchMessage({ type: 'jsonl:status', status: 'watching', replayComplete: true, fileHead: 'head', fileSize: 500, ...stamp })
  expect(live.mock.calls.flat().filter((arg: any) => arg?.copyEnd !== undefined)).toEqual([])
})

it('memory that already reaches back into the local copy is the replay; the copy is not painted again', async () => {
  const { m, internal } = reattached()
  internal.session.dispatchMessage({ type: 'jsonl:entries', entries: [chat('u2', 200), chat('a2', 300), chat('u3', 400)], ...stamp })
  internal.session.dispatchMessage({ type: 'jsonl:status', status: 'watching', replayComplete: true, fileHead: 'head', fileSize: 500, ...stamp })
  expect(await m.replayFromMirror(undefined, () => {})).toBe(0)
})
