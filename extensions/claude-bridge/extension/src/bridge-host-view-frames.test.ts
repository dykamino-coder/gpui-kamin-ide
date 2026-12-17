import { expect, it, vi } from 'vitest'
const ipc = vi.hoisted(() => ({ emit: () => {}, on: () => {} }))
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
import { catchUp } from '@kamin/bridge-host/catch-up'
import { FolderChanges } from '@kamin/bridge-host/folder-change'

// A two-word turn sent the KaminIDE chat page 25 console frames it never draws
// and the same capability and hook state again and again (live 11.12).

type Frame = { channel: string; args: unknown[] }
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve)) }

function host() {
  const seen = new Map<string, Frame[]>()
  const view = (name: string) => {
    seen.set(name, [])
    let listener: ((msg: unknown) => void) | undefined
    const v = {
      accept: true,
      postMessage: async (frame: Frame) => (v.accept && seen.get(name)!.push(frame), v.accept),
      onDidReceiveMessage: (fn: (msg: unknown) => void) => { listener = fn; return { dispose() {} } },
      say: (msg: unknown) => listener?.(msg),
    }
    return v
  }
  const bridge = Object.assign(Object.create(BridgeHost.prototype), {
    webviews: new Set(),
    webviewRoles: new Map(),
    disposed: false,
    sink: {},
    folderChanges: new FolderChanges(),
    invokeDiagnostics: { attach() {}, detach() {}, setHidden() {} },
    resync: { isHidden: () => false, markStale: vi.fn(), setVisible: () => false, forget() {} },
    resyncRuns: { need() {}, stalled: () => true, reset() {}, forget() {} },
    tabManager: { forgetTerminalView: vi.fn() },
  }) as BridgeHost
  const of = (name: string, channel: string) => seen.get(name)!.filter((m) => m.channel === channel).map((m) => m.args)
  return { bridge, view, of }
}

const cap = { type: 'session:submission', sessionId: 's1', id: '', capable: true, retryable: false }
const idle = { rawTitle: '', isWorking: false, hookDriven: true, promptReady: true, waiting: false }

it('keeps the standalone console off the history path on startup, reveal and live delivery', async () => {
  const f = host()
  const consoleView = f.view('console'), plan = f.view('plan')
  f.bridge.attach(consoleView as never, 'tools', { console: true })
  f.bridge.attach(plan as never, 'tools')
  const replayJsonlToRenderer = vi.fn()
  Object.assign(f.bridge.getTabManager(), { getConnection: () => ({ replayJsonlToRenderer }) })
  const parts = { transcript: { tabId: 'tab', source: 'replay' as const } }
  catchUp(f.bridge, [consoleView as never], parts)
  expect(replayJsonlToRenderer).not.toHaveBeenCalled()
  catchUp(f.bridge, [consoleView as never, plan as never], parts)
  expect(replayJsonlToRenderer).toHaveBeenCalledTimes(1)
  const emit = vi.spyOn(ipc, 'emit')
  try {
    consoleView.say({ kind: 'send', channel: 'jsonl:request-replay', args: ['tab'] })
    expect(emit).not.toHaveBeenCalled()
  } finally { emit.mockRestore() }
  f.bridge.broadcast('jsonl-status', 'tab', { status: 'watching', replayComplete: true })
  f.bridge.broadcast('jsonl-entries', 'tab', [{ type: 'user', uuid: 'u', message: { content: 'text' } }])
  f.bridge.broadcast('pty-output', 'tab', 'terminal')
  await settle()
  expect(f.of('console', 'jsonl-status')).toEqual([])
  expect(f.of('console', 'jsonl-entries')).toEqual([])
  expect(f.of('console', 'pty-output')).toEqual([['tab', 'terminal']])
  expect(f.of('plan', 'jsonl-status')).toHaveLength(1)
})

it('a chat with hooks sends its console output whole and in order to the Console panel and the browser page only', async () => {
  const f = host()
  const chat = f.view('chat'), consoleView = f.view('console'), plan = f.view('plan'), shell = f.view('shell')
  f.bridge.attach(chat as never, 'chat')
  f.bridge.attach(consoleView as never, 'tools', { console: true })
  f.bridge.attach(plan as never, 'tools')
  f.bridge.attach(shell as never, 'chat', { shell: true })
  // Before its hooks report, every page may still guess the prompt from it.
  f.bridge.broadcast('pty-output', 'tab', 'a', 1)
  f.bridge.broadcast('session:activity', 'tab', idle)
  for (const [data, mark] of [['b', 2], ['c', undefined], ['d', 3]] as const) {
    if (mark === undefined) f.bridge.broadcast('pty-output', 'tab', data)
    else f.bridge.broadcast('pty-output', 'tab', data, mark)
  }
  f.bridge.broadcast('pty-output', 'other', 'x', 4)
  await settle()
  const all = [['tab', 'a', 1], ['tab', 'b', 2], ['tab', 'c'], ['tab', 'd', 3], ['other', 'x', 4]]
  expect(f.of('console', 'pty-output')).toEqual(all)
  expect(f.of('shell', 'pty-output')).toEqual(all)
  expect(f.of('chat', 'pty-output')).toEqual([['tab', 'a', 1], ['other', 'x', 4]])
  expect(f.of('plan', 'pty-output')).toEqual([['tab', 'a', 1], ['other', 'x', 4]])
  // A new CLI starts without hooks again.
  f.bridge.broadcast('pty-exit', 'tab', 0)
  f.bridge.broadcast('pty-output', 'tab', 'e', 5)
  await settle()
  expect(f.of('chat', 'pty-output').at(-1)).toEqual(['tab', 'e', 5])
})

it('a view gets a restated state once; a message from its page, a refusal or a shown/hidden change sends it again', async () => {
  const f = host()
  const chat = f.view('chat')
  f.bridge.attach(chat as never, 'chat')
  const restate = () => { f.bridge.broadcast('session:submission', 'tab', cap); f.bridge.broadcast('session:activity', 'tab', idle) }
  restate(); restate()
  await settle()
  expect([f.of('chat', 'session:submission').length, f.of('chat', 'session:activity').length]).toEqual([1, 1])
  chat.say({ kind: 'send', channel: 'diag:noop', args: [] })
  await settle()
  restate()
  await settle()
  expect([f.of('chat', 'session:submission').length, f.of('chat', 'session:activity').length]).toEqual([2, 2])
  chat.accept = false
  f.bridge.broadcast('session:activity', 'tab', { ...idle, promptReady: false })
  await settle()
  chat.accept = true
  f.bridge.broadcast('session:activity', 'tab', { ...idle, promptReady: false })
  f.bridge.setWebviewVisible(chat as never, false)
  f.bridge.broadcast('session:activity', 'tab', { ...idle, promptReady: false })
  await settle()
  expect(f.of('chat', 'session:activity').map((a) => (a[1] as typeof idle).promptReady)).toEqual([true, true, false, false])
})
