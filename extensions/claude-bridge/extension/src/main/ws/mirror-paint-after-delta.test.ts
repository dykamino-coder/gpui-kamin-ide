import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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

import { ConnectionManager } from './connection-manager'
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
    const mirror = (m as any).mirror
    m.disconnect({ endSession: true })
    await mirror?.queue
    await mirror?.close()
  }
  vi.unstubAllEnvs()
  await rm(cache, { recursive: true, force: true })
})

function reattached() {
  const m = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as ConnectionConfig,
    { isDestroyed: () => false, webContents: { send: vi.fn() } } as unknown as BrowserWindow, 'tab', A)
  managers.push(m)
  const internal = m as any
  internal.ws = { readyState: 1, bufferedAmount: 0, send: vi.fn(), removeAllListeners: vi.fn(), on: vi.fn(), close: vi.fn(), terminate: vi.fn() }
  internal.dispatchMessage({ type: 'session:created', sessionId: 'live', reattached: true })
  internal.dispatchMessage({ type: 'session:conversation-id', ...stamp })
  return { m, internal }
}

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
  internal.dispatchMessage({ type: 'jsonl:entries', entries: [{ type: 'cost-state', uuid: 'c1', _pos: 400, _posEnd: 480 }], ...stamp })
  internal.dispatchMessage({ type: 'jsonl:status', status: 'watching', replayComplete: true, fileHead: 'head', fileSize: 480, ...stamp })
  expect(await reload(m)).toEqual(['u1', 'a1', 'u2', 'a2'])
})

it('new chat rows after the local copy come on top of it, not instead of it', async () => {
  const { m, internal } = reattached()
  internal.dispatchMessage({ type: 'jsonl:entries', entries: [chat('u3', 400)], ...stamp })
  internal.dispatchMessage({ type: 'jsonl:status', status: 'watching', replayComplete: true, fileHead: 'head', fileSize: 500, ...stamp })
  const sent = await reload(m)
  expect(sent.slice(0, 4)).toEqual(['u1', 'a1', 'u2', 'a2'])
  expect(sent).toContain('u3')
})

it('memory that already reaches back into the local copy is the replay; the copy is not painted again', async () => {
  const { m, internal } = reattached()
  internal.dispatchMessage({ type: 'jsonl:entries', entries: [chat('u2', 200), chat('a2', 300), chat('u3', 400)], ...stamp })
  internal.dispatchMessage({ type: 'jsonl:status', status: 'watching', replayComplete: true, fileHead: 'head', fileSize: 500, ...stamp })
  expect(await m.replayFromMirror(undefined, () => {})).toBe(0)
})
