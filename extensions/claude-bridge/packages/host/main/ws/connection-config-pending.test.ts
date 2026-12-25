import { HostToolCatalog } from '../mcp/host-declaration'
import { afterEach, expect, it, vi } from 'vitest'

// A chat the user reopens shows its history before the hook upload ends: the
// resume goes out at once (`configPending`), the server answers with the
// history (`session:created` + `cliPending`) and starts the CLI after the
// upload result (`session:config-ready`), then says `session:started`.

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))

import { ConnectionManager } from './kaminide-tab'
import type { ConnectionConfig } from '../../shared/types'
import type { BrowserWindow } from '@kaminide/host-compat'
import { TabHooks } from '@kamin/bridge-client/host/tab-hooks'
const tabHooks = new TabHooks()

const CONVERSATION = '00000000-0000-4000-8000-000000000001'
const managers: ConnectionManager[] = []
afterEach(() => {
  for (const m of managers.splice(0)) m.disconnect({ endSession: true })
})

function manager(stored?: string) {
  const sent: Array<{ channel: string; args: unknown[] }> = []
  const window = { webContents: { send: (channel: string, ...args: unknown[]) => sent.push({ channel, args }) } }
  const m = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as ConnectionConfig,
    window as unknown as BrowserWindow, 'tab', stored, undefined, undefined, tabHooks)
  managers.push(m)
  const frames: Array<Record<string, unknown>> = []
  const socket = {
    readyState: 1, bufferedAmount: 0,
    send: (frame: string) => frames.push(JSON.parse(frame)),
    removeAllListeners: vi.fn(), on: vi.fn(), close: vi.fn(), terminate: vi.fn(),
  }
  const internal = m as any
  internal.session.link.adopt(socket)
  let finishSync!: (ok: boolean) => void
  m.prepareHookSnapshot = () => new Promise<boolean>((resolve) => (finishSync = resolve))
  return { m, internal, frames, socket, sent, finishSync: (ok: boolean) => finishSync(ok) }
}

const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }

it('a reopened chat asks for its history before the hook upload ends', async () => {
  const f = manager(CONVERSATION)
  await f.internal.session.start.begin(f.socket)
  expect(f.frames).toHaveLength(1)
  expect(f.frames[0]).toMatchObject({ type: 'session:resume', conversationId: CONVERSATION, configPending: true })
  expect(f.frames[0]).not.toHaveProperty('hookSyncFailed')
})

it('the upload result goes to a server that holds the CLI for it, whichever comes first', async () => {
  for (const order of ['sync-first', 'server-first'] as const) {
    const f = manager(CONVERSATION)
    await f.internal.session.start.begin(f.socket)
    const created = () => f.internal.session.dispatchMessage({ type: 'session:created', sessionId: 's1', engine: 'codex', cliPending: true })
    if (order === 'server-first') created()
    f.finishSync(false)
    await flush()
    if (order === 'sync-first') created()
    expect(f.frames.filter((frame) => frame.type === 'session:config-ready')).toEqual([
      { type: 'session:config-ready', hookSyncFailed: true, codexHookProtocol: 1 },
    ])
  }
})

it.each([true, false])('answers the live attach challenge once with the upload result (%s)', async ok => {
  const f = manager(CONVERSATION)
  await f.internal.session.start.begin(f.socket)
  expect(f.frames[0]).toMatchObject({ configPending: true, configOnAttach: true })
  const ask = () => f.internal.session.dispatchMessage({ type: 'session:config-request', attachId: 'ticket' })
  if (ok) ask()
  f.finishSync(ok)
  await flush()
  ask()
  expect(f.frames.slice(1)).toEqual([{ type: 'session:config-ready', attachId: 'ticket', hookSyncFailed: !ok, codexHookProtocol: 1 }])
})

it('retains the pending upload on live attach and repeats it after a failed synchronization', async () => {
  const f = manager(CONVERSATION)
  await f.internal.session.start.begin(f.socket)
  f.internal.session.dispatchMessage({ type: 'session:created', sessionId: 's1', engine: 'claude', reattached: true })
  f.internal.session.dispatchMessage({ type: 'session:config-request', attachId: 'first' })
  f.finishSync(false)
  await flush()
  f.internal.session.dispatchMessage({ type: 'session:config-request', attachId: 'retry' })
  f.finishSync(true)
  await flush()
  expect(f.frames.filter(frame => frame.type === 'session:config-ready')).toEqual([
    { type: 'session:config-ready', attachId: 'first', hookSyncFailed: true, codexHookProtocol: 1 },
    { type: 'session:config-ready', attachId: 'retry', hookSyncFailed: false, codexHookProtocol: 1 },
  ])
})

it('a server that started the CLI at once gets no upload result', async () => {
  const f = manager(CONVERSATION)
  await f.internal.session.start.begin(f.socket)
  f.internal.session.dispatchMessage({ type: 'session:created', sessionId: 's1', engine: 'claude' })
  f.finishSync(true)
  await flush()
  expect(f.frames.map((frame) => frame.type)).toEqual(['session:resume', 'session:workspace-permission'])
})

it('restarts a timed-out upload and ignores its late result', async () => {
  const f = manager(CONVERSATION)
  const uploads: Array<(ok: boolean) => void> = []
  f.m.prepareHookSnapshot = () => new Promise(resolve => uploads.push(resolve))
  await f.internal.session.start.begin(f.socket)
  f.internal.session.dispatchMessage({ type: 'session:config-request', attachId: 'expired' })
  f.internal.session.dispatchMessage({ type: 'session:config-request', attachId: 'retry' })
  expect(uploads).toHaveLength(2)
  uploads[0](false)
  await flush()
  expect(f.frames.filter(frame => frame.type === 'session:config-ready')).toEqual([])
  uploads[1](true)
  await flush()
  expect(f.frames.filter(frame => frame.type === 'session:config-ready')).toEqual([
    { type: 'session:config-ready', attachId: 'retry', hookSyncFailed: false, codexHookProtocol: 1 },
  ])
})

it('a new chat still waits for the upload: the server starts its CLI at once', async () => {
  const f = manager()
  const started = f.internal.session.start.begin(f.socket)
  await flush()
  expect(f.frames).toEqual([])
  f.finishSync(true)
  await started
  expect(f.frames[0]).toMatchObject({ type: 'session:create', codexHookProtocol: 1, hookSyncFailed: false })
})

it('session:started brings the running CLI without restarting the transcript', async () => {
  const f = manager(CONVERSATION)
  await f.internal.session.start.begin(f.socket)
  f.internal.session.dispatchMessage({ type: 'session:created', sessionId: 's1', engine: 'claude', cliPending: true })
  const searching = () => f.sent.filter((e) => e.channel === 'jsonl-status').length
  const before = searching()
  f.internal.session.dispatchMessage({
    type: 'session:started', sessionId: 's1', engine: 'claude', model: 'claude-opus-5-5', effort: 'high', mcpTaskOwner: 'owner-1',
  })
  expect(searching()).toBe(before)
  expect(f.internal.session.tools.mcp.owner).toBe('owner-1')
  expect(f.m.getExtendedState()).toMatchObject({ status: 'authenticated', sessionId: 's1' })
  expect(f.sent.filter((e) => e.channel === 'session-restarted').at(-1)?.args[1]).toMatchObject({ model: 'claude-opus-5-5', effort: 'high' })
})

const declaration = { platform: 'linux', place: 'workspace', tools: ['Read', 'Glob'] }
afterEach(() => {
  tabHooks.hostTools = undefined
  tabHooks.whenExternalToolsReady = null
})

it('shares one local probe across 20 cold tabs while external discovery is pending', async () => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  tabHooks.whenExternalToolsReady = () => gate
  const probe = vi.fn(async () => declaration)
  tabHooks.hostTools = new HostToolCatalog(probe)
  const tabs = Array.from({ length: 20 }, () => manager(CONVERSATION))
  const starts = tabs.map(f => f.internal.session.start.begin(f.socket))
  await flush()
  const early = probe.mock.calls.length
  release()
  await Promise.all(starts)
  expect(probe).toHaveBeenCalledTimes(1)
  expect(early).toBe(1)
  for (const tab of tabs) expect(tab.frames[0].host).toEqual(declaration)
  const warm = manager(CONVERSATION)
  await warm.internal.session.start.begin(warm.socket)
  expect(probe).toHaveBeenCalledTimes(1)
  tabHooks.hostTools = new HostToolCatalog(async () => ({ ...declaration, tools: ['Bash'] }))
  await tabHooks.hostTools.prepare()
  warm.m.resume(CONVERSATION)
  expect(warm.frames.at(-1)?.host).toEqual(declaration)
  expect(warm.internal.session.tools.callContext().availableTools).toEqual(declaration.tools)
})

it('retries after a probe failure without blocking legacy sessions', async () => {
  const probe = vi.fn(async () => declaration).mockRejectedValueOnce(new Error('unavailable'))
  tabHooks.hostTools = new HostToolCatalog(probe)
  const f = manager(CONVERSATION)
  await f.internal.session.start.begin(f.socket)
  expect(f.frames[0].host).toBeUndefined()
  await f.internal.session.start.begin(f.socket)
  expect(f.frames[1].host).toEqual(declaration)
})

it('discards late probes from a replaced host and does not start a stale hook upload', async () => {
  let release!: (value: typeof declaration) => void
  tabHooks.hostTools = new HostToolCatalog(() => new Promise(resolve => { release = resolve }))
  const old = manager(CONVERSATION)
  old.m.prepareHookSnapshot = vi.fn(async () => true)
  const start = old.internal.session.start.begin(old.socket)
  await flush()
  old.internal.session.link.adopt(null)
  tabHooks.hostTools = new HostToolCatalog(async () => declaration)
  const fresh = manager(CONVERSATION)
  await fresh.internal.session.start.begin(fresh.socket)
  release({ ...declaration, tools: ['Bash'] })
  await start
  expect(tabHooks.hostTools.current).toEqual(declaration)
  expect(old.m.prepareHookSnapshot).not.toHaveBeenCalled()
  expect(old.frames).toEqual([])
})
