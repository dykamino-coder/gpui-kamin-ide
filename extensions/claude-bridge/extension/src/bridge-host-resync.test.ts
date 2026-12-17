import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({}))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: { emit: () => {} } }))
vi.mock('@kamin/bridge-host/main/tab-manager', () => ({}))
vi.mock('@kamin/bridge-host/main/config/store', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/sessions', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/config', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/tabs', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/skills-agents', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/hooks', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/logs', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/mcp', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/plugins', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/marketplaces', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/monitors', () => ({}))
vi.mock('@kamin/bridge-host/main/plugin-monitors', () => ({}))
vi.mock('@kamin/bridge-host/main/plugin-lsp', () => ({}))
vi.mock('@kamin/bridge-host/main/sync/sync-client', () => ({}))
vi.mock('@kamin/bridge-host/main/error-log', () => ({}))
vi.mock('@kamin/bridge-host/main/mcp/tools/ui-tools', () => ({}))
vi.mock('@kamin/bridge-host/main/notifications/toast-window', () => ({}))
vi.mock('@kamin/bridge-host/main/mcp/permission-manager', () => ({}))
vi.mock('@kamin/bridge-host/main/mcp/manager', () => ({}))
vi.mock('@kamin/bridge-host/main/mcp/executor', () => ({}))
vi.mock('@kamin/bridge-host/main/hooks/emit-bridge-event', () => ({}))
vi.mock('@kamin/bridge-host/main/ws/kaminide-tab', () => ({}))
vi.mock('@kamin/bridge-host/core-ipc', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/sync', () => ({}))
vi.mock('@kamin/bridge-host/incident-diagnostics', () => ({}))

import { BridgeHost } from './bridge-host'
import { catchUp, resyncParts } from '@kamin/bridge-host/catch-up'
import { FIRST_PAUSE_MS, MAX_FAILURES } from '@kamin/bridge-host/view-resyncs'
import { ResyncTracker } from '@kamin/bridge-host/resync-tracker'

// Live 10.12: after a turn of 11 parallel 92 KB reads the chat page missed some
// frames. Each refused frame of the catch-up started the next catch-up as soon
// as any other frame got through, every catch-up carried the receipts of ~43
// chats, and the page received ~20 frames a second while idle for 10+ minutes;
// page requests took 3-5.7 s until KaminIDE was restarted.

type Frame = { channel: string; args: unknown[] }
const CHATS = 43

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.useRealTimers() })

const settle = async () => { for (let i = 0; i < 40; i++) await new Promise((resolve) => setImmediate(resolve)) }

function stand() {
  const page: Frame[] = []
  const state = { refusing: true }
  // A slow page: it takes small live notices, refuses transcript and catch-up frames.
  const view = { postMessage: vi.fn(async (frame: Frame) => {
    if (state.refusing && frame.channel !== 'session:activity') return false
    page.push(frame)
    return true
  }) }
  const connection = {
    replayJsonlToRenderer: ({ to }: { to: (channel: string, ...args: unknown[]) => void }) => {
      for (let i = 0; i < 10; i++) to('jsonl-entries', 'a', [{ uuid: `e${i}` }])
      to('jsonl-status', 'a', { status: 'watching', replayComplete: true })
    },
  }
  const host = Object.assign(Object.create(BridgeHost.prototype), {
    webviews: new Set([view]),
    webviewRoles: new Map([[view, 'chat']]),
    resync: new ResyncTracker(),
    invokeDiagnostics: { setHidden: () => {} },
    deferredReplies: { phases: () => [], take: () => [] },
    folderChanges: { deliver: () => {} },
    tabManager: {
      forgetTerminalView: vi.fn(),
      tabListSnapshot: () => ({ tabs: [{ id: 'a' }], revision: 1 }),
      activeSwitch: () => ({ tabId: 'a', seq: 1, generation: 'g' }),
      getConnection: (id: string) => (id === 'a' ? connection : undefined),
    },
    catchUpFrames: () => Array.from({ length: CHATS }, (_, i) =>
      ({ channel: 'session:submission', args: [i === 0 ? 'a' : `chat-${i}`, { id: `m${i}`, state: 'read', snapshot: true }] })),
  }) as BridgeHost
  const resyncs: number[] = []
  // As SessionsBridge.resyncActive does, without its 300 ms coalescing.
  host.setResyncHandler((views) => {
    resyncs.push(Date.now())
    host.runResync(views, (send) => catchUp(host as never, views, resyncParts('a'), send))
  })
  const stalled = vi.fn()
  host.setResyncStalledHandler(stalled)
  return { host, view, page, state, resyncs, stalled }
}

it('the refused frames of a resync never start the next one, even when other frames get through', async () => {
  const f = stand()
  f.host.broadcast('jsonl-entries', 'a', [{ uuid: 'live' }])
  await settle()
  expect(f.resyncs).toHaveLength(1)
  for (let i = 0; i < 10; i++) {
    f.host.broadcast('session:activity', 'a', { isWorking: false })
    f.host.broadcast('jsonl-entries', 'a', [{ uuid: `live-${i}` }])
    await settle()
  }
  expect(f.resyncs, 'one resync in flight per view').toHaveLength(1)
})

it('a refused resync is repeated after a growing pause and ends as "not responding"', async () => {
  const f = stand()
  f.host.broadcast('jsonl-entries', 'a', [{ uuid: 'live' }])
  await settle()
  for (let failure = 1; failure < MAX_FAILURES; failure++) {
    const pause = FIRST_PAUSE_MS * 2 ** (failure - 1)
    vi.advanceTimersByTime(pause - 1)
    await settle()
    expect(f.resyncs).toHaveLength(failure)
    vi.advanceTimersByTime(1)
    await settle()
    expect(f.resyncs).toHaveLength(failure + 1)
  }
  expect(f.stalled).toHaveBeenCalledOnce()
  vi.advanceTimersByTime(60_000)
  f.host.broadcast('jsonl-entries', 'a', [{ uuid: 'after' }])
  await settle()
  expect(f.resyncs, 'nothing more until the page reloads or is shown again').toHaveLength(MAX_FAILURES)
  // Shown again: a clean slate, one more try.
  f.host.setWebviewVisible(f.view as never, false)
  f.host.setWebviewVisible(f.view as never, true)
  await settle()
  expect(f.resyncs).toHaveLength(MAX_FAILURES + 1)
})

it('only a resync the view took completely re-arms the next one', async () => {
  const f = stand()
  f.host.broadcast('jsonl-entries', 'a', [{ uuid: 'live' }])
  await settle()
  f.state.refusing = false
  vi.advanceTimersByTime(FIRST_PAUSE_MS)
  await settle()
  expect(f.resyncs).toHaveLength(2)
  expect(f.stalled).not.toHaveBeenCalled()
  // Confirmed: a later miss gets its own resync at once.
  f.state.refusing = true
  f.host.broadcast('jsonl-entries', 'a', [{ uuid: 'later' }])
  await settle()
  expect(f.resyncs).toHaveLength(3)
})

function sizedStand() {
  const f = stand()
  f.state.refusing = false
  const posts: unknown[] = []
  f.view.postMessage.mockImplementation(async (frame: Frame) => {
    if (JSON.stringify(frame).length > 1024 * 1024) return false
    posts.push(frame)
    return true
  })
  Object.assign(f.host, { partedPosts: true })
  const joined = async () => {
    const { joinParts } = await import('@kamin/bridge-browser-client/parts')
    const out: Frame[] = []
    const join = joinParts((frame) => out.push(frame as Frame))
    for (const post of posts) join(post)
    return out
  }
  return { ...f, posts, joined }
}

it('any frame over the 1 MiB post limit reaches the page whole, whatever its channel', async () => {
  const f = sizedStand()
  const payload = { blob: 'y'.repeat(3 * 1024 * 1024), mark: 'end' }
  f.host.broadcast('some:channel-nobody-listed', 'a', payload)
  f.host.broadcast('small:one', 'a', 1)
  await settle()
  const joined = await f.joined()
  expect(joined.map((frame) => frame.channel)).toEqual(['some:channel-nobody-listed', 'small:one'])
  expect(joined[0]!.args[1]).toEqual(payload)
  expect(f.posts.length, 'the large frame went in parts, the small one as it is').toBeGreaterThan(2)
  expect(f.resyncs, 'nothing was refused').toHaveLength(0)
})

it('transcript frames over the 1 MiB post limit reach the page in parts instead of being refused', async () => {
  const f = stand()
  f.state.refusing = false
  const posts: unknown[] = []
  const limit = 1024 * 1024
  f.view.postMessage.mockImplementation(async (frame: Frame) => {
    if (JSON.stringify(frame).length > limit) return false
    posts.push(frame)
    return true
  })
  Object.assign(f.host, { partedPosts: true })
  const read = 'x'.repeat(92 * 1024)
  const rows = Array.from({ length: 14 }, (_, i) => ({ uuid: `r${i}`, type: 'user', toolUseResult: read }))
  for (const channel of ['jsonl-entries', 'jsonl:older-page'])
    f.host.broadcast(channel, 'a', channel === 'jsonl-entries' ? rows : { beforePos: 9, records: rows })
  await settle()
  const { joinParts } = await import('@kamin/bridge-browser-client/parts')
  const joined: Frame[] = []
  const join = joinParts((frame) => joined.push(frame as Frame))
  for (const post of posts) join(post)
  expect(joined.map((frame) => frame.channel)).toEqual(['jsonl-entries', 'jsonl:older-page'])
  expect((joined[0]!.args[1] as unknown[]).length).toBe(14)
  expect(f.resyncs, 'nothing was refused').toHaveLength(0)
})

it('a chat page resync carries the receipts of the chat it shows, not of every chat', async () => {
  const f = stand()
  f.state.refusing = false
  f.host.setWebviewVisible(f.view as never, false)
  f.host.broadcast('jsonl-entries', 'a', [{ uuid: 'hidden' }])
  f.host.setWebviewVisible(f.view as never, true)
  await settle()
  expect(f.resyncs).toHaveLength(1)
  const receipts = f.page.filter((frame) => frame.channel === 'session:submission').map((frame) => frame.args[0])
  expect(receipts).toEqual(['a'])
  expect(f.page.filter((frame) => frame.channel === 'jsonl-entries')).toHaveLength(10)
})
