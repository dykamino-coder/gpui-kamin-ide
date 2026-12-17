import { expect, it, vi } from 'vitest'
const ipc = vi.hoisted(() => ({ emit: (..._args: unknown[]) => {} }))
vi.mock('vscode', () => ({}))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: ipc }))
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

// Exercise the actual fan-out with inert views; the constructor's startup stays out.
function fanOut() {
  const got = new Map<string, string[]>()
  const views = (['chat', 'tools', 'customize'] as const).map((role) => {
    const seen: string[] = []
    got.set(role, seen)
    return { role, view: { postMessage: async (frame: { channel: string }) => { seen.push(frame.channel); return true } } }
  })
  const host = Object.assign(Object.create(BridgeHost.prototype), {
    webviews: new Set(views.map((v) => v.view)),
    webviewRoles: new Map(views.map((v) => [v.view, v.role])),
    resync: { isHidden: () => false, markStale: () => {} },
    tabManager: { forgetTerminalView: vi.fn() },
  }) as BridgeHost
  return { host, got }
}

it('names the view a console report came from and ignores one from a view that is sent no output', async () => {
  const f = fanOut()
  const emit = vi.spyOn(ipc, 'emit')
  const host = f.host as unknown as { onMessage(msg: unknown, source: unknown): Promise<void>; event: unknown; resync: unknown }
  host.event = { sender: 'sink' }
  const view = {}
  await host.onMessage({ kind: 'send', channel: 'pty-drawn', args: ['tab', 3] }, view)
  expect(emit).toHaveBeenLastCalledWith('pty-drawn',
    { sender: 'sink', view, to: expect.any(Function), replay: expect.any(Function) }, 'tab', 3)
  emit.mockClear()
  host.resync = { isHidden: () => true, markStale: () => {}, setVisible: () => false }
  await host.onMessage({ kind: 'send', channel: 'pty-drawn', args: ['tab', 4] }, view)
  expect(emit, 'a late report from a hidden view').not.toHaveBeenCalled()
  await host.onMessage({ kind: 'send', channel: 'pty-drawn', args: ['tab', null] }, view)
  expect(emit, 'withdrawing always goes through').toHaveBeenCalledOnce()
})

it('stops counting a view for console flow when it is hidden or refuses delivery', async () => {
  const f = fanOut()
  const forget = (f.host as unknown as { tabManager: { forgetTerminalView: ReturnType<typeof vi.fn> } }).tabManager.forgetTerminalView
  const view = { postMessage: vi.fn(async () => false) }
  Object.assign(f.host, { webviews: new Set([view]), webviewRoles: new Map([[view, 'tools']]),
    invokeDiagnostics: { setHidden: () => {} },
    resync: { isHidden: () => false, markStale: () => {}, setVisible: () => false } })
  f.host.setWebviewVisible(view as never, false)
  expect(forget).toHaveBeenCalledWith(view)
  forget.mockClear()
  f.host.broadcast('pty-output', 'tab', 'data', 1)
  await new Promise(resolve => setImmediate(resolve))
  expect(forget).toHaveBeenCalledWith(view)
})

it('sends the commands snapshot only to chat views and the diagnostic logs only to customize', () => {
  const f = fanOut()
  for (const channel of ['commands:snapshot', 'commands:output', 'mcp:test-log', 'mcp:test-log-cleared', 'logs:entry', 'mcp-servers-changed'])
    f.host.broadcast(channel, 'tab', {})
  expect(f.got.get('chat')).toEqual(['commands:snapshot', 'commands:output', 'mcp-servers-changed'])
  expect(f.got.get('tools')).toEqual(['mcp-servers-changed'])
  expect(f.got.get('customize')).toEqual(['mcp:test-log', 'mcp:test-log-cleared', 'logs:entry', 'mcp-servers-changed'])
})

it('coalesces refused state delivery into one resync and never replays a one-shot', async () => {
  const f = fanOut()
  const resync = vi.fn()
  const stale = vi.fn()
  const view = { postMessage: vi.fn(async () => false) }
  Object.assign(f.host, { webviews: new Set([view]), webviewRoles: new Map([[view, 'chat']]),
    resync: { isHidden: () => false, markStale: stale, setVisible: () => true } })
  f.host.setResyncHandler(resync)
  f.host.broadcast('toast:show', 'once')
  await new Promise(resolve => setImmediate(resolve))
  expect(resync).not.toHaveBeenCalled()
  f.host.broadcast('tab:switched', 'a')
  f.host.broadcast('tab:switched', 'b')
  await new Promise(resolve => setImmediate(resolve))
  expect(stale).toHaveBeenCalled()
  expect(resync).toHaveBeenCalledTimes(1)
  f.host.broadcast('tab:switched', 'still refused')
  await new Promise(resolve => setImmediate(resolve))
  expect(resync).toHaveBeenCalledTimes(1)
  expect(view.postMessage).toHaveBeenCalledTimes(4)
})

// Live 1.0.165 restart: the chat view refused the tab lists sent while it was
// starting, kept a one-tab list, and showed a restored chat as "Disconnected"
// forever. The tab list is state: a view that missed it, refused or hidden, is
// caught up (the catch-up sends the current list first).
it('a refused or hidden tab list makes the view stale and is caught up', async () => {
  const f = fanOut()
  const resync = vi.fn()
  const stale = vi.fn()
  const view = { postMessage: vi.fn(async () => false) }
  let hidden = false
  Object.assign(f.host, { webviews: new Set([view]), webviewRoles: new Map([[view, 'chat']]),
    resync: { isHidden: () => hidden, markStale: stale, setVisible: () => true } })
  f.host.setResyncHandler(resync)
  f.host.broadcast('tab:list-changed', [{ id: 'restored' }])
  await new Promise(resolve => setImmediate(resolve))
  expect(resync).toHaveBeenCalledTimes(1)
  stale.mockClear()
  hidden = true
  f.host.broadcast('tab:list-changed', [{ id: 'restored' }, { id: 'warm' }])
  expect(stale).toHaveBeenCalledWith(view)
})

it('does not feed delivery failures back into the captured console transport', async () => {
  const f = fanOut()
  const view = { postMessage: vi.fn(async () => false) }
  Object.assign(f.host, { webviews: new Set([view]), webviewRoles: new Map([[view, 'chat']]) })
  const captured = vi.spyOn(console, 'warn').mockImplementation(() => {
    if (view.postMessage.mock.calls.length < 8) f.host.broadcast('logs:entry', 'delivery warning')
  })
  try {
    f.host.broadcast('toast:show', 'one-shot')
    await new Promise(resolve => setImmediate(resolve))
    expect(captured).not.toHaveBeenCalled()
    expect(view.postMessage).toHaveBeenCalledTimes(1)
  } finally { captured.mockRestore() }
})

it('a catch-up reaches only the views it is for, in order, and only what their role renders', async () => {
  const f = fanOut()
  const [chat, tools] = [...(f.host as any).webviews] as Array<{ postMessage: unknown }>
  const send = f.host.catchUpSink([chat, tools] as never)
  send('tab:switched', 'a', 3, 'g')
  send('jsonl-entries', 'a', [1])
  send('streaming-entry', 'a', {})
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve))
  expect(f.got.get('chat')).toEqual(['tab:switched', 'jsonl-entries', 'streaming-entry'])
  expect(f.got.get('tools')).toEqual(['tab:switched', 'jsonl-entries'])
  expect(f.got.get('customize')).toEqual([])
})
it('a live event sent during a catch-up reaches the view after the catch-up, as in the browser host', async () => {
  const seen: string[] = []
  let release: () => void = () => {}
  // The first delivery stalls (a slow view): the catch-up is still on its way.
  let first = true
  const view = { postMessage: (frame: { channel: string }) => {
    seen.push(frame.channel)
    if (!first) return Promise.resolve(true)
    first = false
    return new Promise<boolean>(resolve => { release = () => resolve(true) })
  } }
  const host = Object.assign(Object.create(BridgeHost.prototype), {
    webviews: new Set([view]), webviewRoles: new Map([[view, 'chat']]),
    resync: { isHidden: () => false, markStale: () => {} }, tabManager: { forgetTerminalView: vi.fn() },
  }) as BridgeHost
  const send = host.catchUpSink([view] as never)
  for (let i = 0; i < 12; i++) send('jsonl-entries', 'a', [i])
  host.broadcast('session:activity', 'a', 'busy')
  release()
  for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve))
  expect(seen).toEqual([...Array(12).fill('jsonl-entries'), 'session:activity'])
})
it('files a message before it goes on: the same one sent again reaches no handler, and a reloaded view gets its receipt', async () => {
  const { NativeSubmissions } = await import('@kamin/bridge-host/main/native-submissions')
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'host-submissions-'))
  try {
    const f = fanOut()
    const emit = vi.spyOn(ipc, 'emit')
    const host = f.host as unknown as {
      onMessage(msg: unknown, source: unknown): Promise<void>
      event: unknown
      submissions: unknown
      tabManager: Record<string, unknown>
      catchUpFrames(): Array<{ channel: string; args: unknown[] }>
    }
    host.event = { sender: 'sink' }
    Object.assign(host.tabManager, { getConnection: (id: string) => (id === 'tab-1' ? {} : undefined) })
    host.submissions = new NativeSubmissions({
      storageDir: () => dir,
      config: () => ({ serverUrl: 'ws://synthetic.invalid', token: 'synthetic-not-a-credential' }),
      publish: (channel, ...args) => f.host.broadcast(channel, ...args),
      entries: () => [],
      chat: (id) => id,
    })
    const message = { kind: 'send', channel: 'pty-submit-text', args: ['tab-1', 'run the tests', 'm1'] }
    await host.onMessage(message, {})
    await host.onMessage(message, {})
    expect(emit.mock.calls.filter(([channel]) => channel === 'pty-submit-text')).toHaveLength(1)
    const receipt = host.catchUpFrames().find((frame) => frame.channel === 'session:submission')
    expect(receipt?.args).toEqual(['tab-1', expect.objectContaining({ id: 'm1', state: 'queued', snapshot: true })])
    emit.mockRestore()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
async function filingHost(dir: string) {
  const { NativeSubmissions } = await import('@kamin/bridge-host/main/native-submissions')
  const f = fanOut()
  const published: Array<{ channel: string; args: unknown[] }> = []
  const host = f.host as unknown as {
    onMessage(msg: unknown, source: unknown): Promise<void>
    event: unknown
    submissions: unknown
    tabManager: Record<string, unknown>
    setReplayedTabResolver(resolve: (tabId: string) => string | null | undefined): void
  }
  host.event = { sender: 'sink' }
  Object.assign(host.tabManager, { getConnection: (id: string) => (id === 'tab-1' ? {} : undefined) })
  host.submissions = new NativeSubmissions({
    storageDir: () => dir,
    config: () => ({ serverUrl: 'ws://synthetic.invalid', token: 'synthetic-not-a-credential' }),
    publish: (channel, ...args) => { published.push({ channel, args }) },
    entries: () => [],
    chat: (id) => id,
  })
  return { host, published }
}
it('gives a message for a chat this host does not have back to the input instead of dropping it', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'host-submissions-'))
  const emit = vi.spyOn(ipc, 'emit')
  try {
    const { host, published } = await filingHost(dir)
    const draft = { text: 'typed while the chat was away' }
    await host.onMessage({ kind: 'send', channel: 'pty-submit-text', args: ['tab-gone', 'typed while the chat was away', 'm9', draft] }, {})
    expect(emit.mock.calls.filter(([channel]) => channel === 'pty-submit-text')).toHaveLength(0)
    expect(published).toContainEqual({ channel: 'session:submission', args: ['tab-gone', expect.objectContaining({
      id: 'm9', text: 'typed while the chat was away', rejected: true, restore: draft })] })
  } finally {
    emit.mockRestore()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
it('sends a frame replayed after a restart to the tab that shows its chat now, and drops one whose chat is closed', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'host-submissions-'))
  const emit = vi.spyOn(ipc, 'emit')
  try {
    const { host } = await filingHost(dir)
    host.setReplayedTabResolver((tabId) => (tabId === 'old-tab' ? 'tab-1' : tabId === 'old-closed' ? null : undefined))
    await host.onMessage({ kind: 'send', channel: 'pty-submit-text', args: ['old-tab', 'sent before the close', 'r1'], __kaminReplayed: true }, {})
    await host.onMessage({ kind: 'send', channel: 'pty-submit-text', args: ['old-closed', 'chat closed since', 'r2'], __kaminReplayed: true }, {})
    await host.onMessage({ kind: 'invoke-diagnostic', id: 1, channel: 'x', generation: 'old', stage: 'renderer-sent', __kaminReplayed: true }, {})
    const sent = emit.mock.calls.filter(([channel]) => channel === 'pty-submit-text')
    expect(sent).toHaveLength(1)
    expect(sent[0]?.slice(2)).toEqual(['tab-1', 'sent before the close', 'r1'])
  } finally {
    emit.mockRestore()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
// Live: a model change journaled before KaminIDE closed was carried out, its
// answer lost with the closing app, and replayed on the next start as a live
// `/model`, which Claude Code saved as the user's default model.
it('does not repeat an action from before a restart: model, effort, interrupt', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'host-submissions-'))
  const emit = vi.spyOn(ipc, 'emit')
  try {
    const { host } = await filingHost(dir)
    host.setReplayedTabResolver((tabId) => (tabId === 'old-tab' ? 'tab-1' : undefined))
    for (const [channel, args] of [
      ['change-model', ['old-tab', 'claude-opus-5-5', 'claude']],
      ['change-effort', ['old-tab', 'low']],
      ['session:interrupt', ['old-tab', []]],
    ] as const)
      await host.onMessage({ kind: 'send', channel, args: [...args], __kaminReplayed: true }, {})
    expect(emit.mock.calls.map(([channel]) => channel)).toEqual([])
  } finally {
    emit.mockRestore()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})