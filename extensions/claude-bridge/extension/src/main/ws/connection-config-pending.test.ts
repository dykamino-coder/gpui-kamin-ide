import { afterEach, expect, it, vi } from 'vitest'

// A chat the user reopens shows its history before the hook upload ends: the
// resume goes out at once (`configPending`), the server answers with the
// history (`session:created` + `cliPending`) and starts the CLI after the
// upload result (`session:config-ready`), then says `session:started`.

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))

import { ConnectionManager } from './connection-manager'
import type { ConnectionConfig } from '../../shared/types'
import type { BrowserWindow } from '@kaminide/host-compat'

const CONVERSATION = '00000000-0000-4000-8000-000000000001'
const managers: ConnectionManager[] = []
afterEach(() => {
  for (const m of managers.splice(0)) m.disconnect({ endSession: true })
})

function manager(stored?: string) {
  const sent: Array<{ channel: string; args: unknown[] }> = []
  const window = { webContents: { send: (channel: string, ...args: unknown[]) => sent.push({ channel, args }) } }
  const m = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as ConnectionConfig,
    window as unknown as BrowserWindow, 'tab', stored)
  managers.push(m)
  const frames: Array<Record<string, unknown>> = []
  const socket = {
    readyState: 1, bufferedAmount: 0,
    send: (frame: string) => frames.push(JSON.parse(frame)),
    removeAllListeners: vi.fn(), on: vi.fn(), close: vi.fn(), terminate: vi.fn(),
  }
  const internal = m as any
  internal.ws = socket
  let finishSync!: (ok: boolean) => void
  m.prepareHookSnapshot = () => new Promise<boolean>((resolve) => (finishSync = resolve))
  return { m, internal, frames, socket, sent, finishSync: (ok: boolean) => finishSync(ok) }
}

const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }

it('a reopened chat asks for its history before the hook upload ends', async () => {
  const f = manager(CONVERSATION)
  await f.internal.startSession(f.socket)
  expect(f.frames).toHaveLength(1)
  expect(f.frames[0]).toMatchObject({ type: 'session:resume', conversationId: CONVERSATION, configPending: true })
  expect(f.frames[0]).not.toHaveProperty('hookSyncFailed')
})

it('the upload result goes to a server that holds the CLI for it, whichever comes first', async () => {
  for (const order of ['sync-first', 'server-first'] as const) {
    const f = manager(CONVERSATION)
    await f.internal.startSession(f.socket)
    const created = () => f.internal.dispatchMessage({ type: 'session:created', sessionId: 's1', engine: 'codex', cliPending: true })
    if (order === 'server-first') created()
    f.finishSync(false)
    await flush()
    if (order === 'sync-first') created()
    expect(f.frames.filter((frame) => frame.type === 'session:config-ready')).toEqual([
      { type: 'session:config-ready', hookSyncFailed: true, codexHookProtocol: 1 },
    ])
  }
})

it('a server that started the CLI at once gets no upload result', async () => {
  const f = manager(CONVERSATION)
  await f.internal.startSession(f.socket)
  f.internal.dispatchMessage({ type: 'session:created', sessionId: 's1', engine: 'claude' })
  f.finishSync(true)
  await flush()
  expect(f.frames.map((frame) => frame.type)).toEqual(['session:resume', 'session:workspace-permission'])
})

it('a new chat still waits for the upload: the server starts its CLI at once', async () => {
  const f = manager()
  const started = f.internal.startSession(f.socket)
  await flush()
  expect(f.frames).toEqual([])
  f.finishSync(true)
  await started
  expect(f.frames[0]).toMatchObject({ type: 'session:create', codexHookProtocol: 1, hookSyncFailed: false })
})

it('session:started brings the running CLI without restarting the transcript', async () => {
  const f = manager(CONVERSATION)
  await f.internal.startSession(f.socket)
  f.internal.dispatchMessage({ type: 'session:created', sessionId: 's1', engine: 'claude', cliPending: true })
  const searching = () => f.sent.filter((e) => e.channel === 'jsonl-status').length
  const before = searching()
  f.internal.dispatchMessage({
    type: 'session:started', sessionId: 's1', engine: 'claude', model: 'claude-opus-5-5', effort: 'high', mcpTaskOwner: 'owner-1',
  })
  expect(searching()).toBe(before)
  expect(f.internal.mcpTaskOwner).toBe('owner-1')
  expect(f.m.getExtendedState()).toMatchObject({ status: 'authenticated', sessionId: 's1' })
  expect(f.sent.filter((e) => e.channel === 'session-restarted').at(-1)?.args[1]).toMatchObject({ model: 'claude-opus-5-5', effort: 'high' })
})
