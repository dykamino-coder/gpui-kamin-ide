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

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach } from 'vitest'
import { BridgeHost } from './bridge-host'
import { NativeSubmissions } from '@kamin/bridge-host/main/native-submissions'

it('exposes the missing conversation to native callers and refuses sends before submission', () => {
  const conn = {
    isIdentityHeld: () => true, getEngine: () => 'claude', getLastModel: () => null, lastEffort: null,
    getExtendedState: () => ({ status: 'error', resumeNotFound: true, error: 'private diagnostic' }),
  }
  const tabManager = { getActiveTabId: () => 'chat', getConnection: () => conn, getTab: () => ({ connection: conn }), submitText: vi.fn() }
  const host = Object.assign(Object.create(BridgeHost.prototype), { tabManager }) as BridgeHost
  expect(host.cmdGetSessionInfo()).toEqual({ tabId: 'chat', engine: 'claude', model: null, effort: null, status: 'error', resumeNotFound: true })
  expect(host.cmdSendMessage('hello', 'chat')).toBe(false)
  expect(host.cmdRegenerateTitle('chat')).toBe(false)
  expect(tabManager.submitText).not.toHaveBeenCalled()
})

it('rejects malformed model and engine ids without falling back to the active engine', () => {
  const changeModel = vi.fn()
  const tabManager = { getActiveTabId: () => 'chat', getConnection: () => ({}), changeModel }
  const host = Object.assign(Object.create(BridgeHost.prototype), { tabManager }) as BridgeHost
  expect(host.cmdChangeModel('opus', 'bad engine')).toBe(false)
  expect(host.cmdChangeModel('invalid id', 'claude')).toBe(false)
  expect(host.cmdChangeModel('opus[1m]')).toBe(true)
  expect(changeModel).toHaveBeenCalledExactlyOnceWith('chat', 'opus[1m]', undefined)
})

it('reports a rejected prompt or effort instead of confirming the presence of a tab', () => {
  const decline = vi.fn(() => false)
  const tabManager = { getActiveTabId: () => 'chat', getConnection: () => ({ isIdentityHeld: () => false }), submitText: decline, changeEffort: decline }
  const host = Object.assign(Object.create(BridgeHost.prototype), { tabManager }) as BridgeHost
  expect(host.cmdSendMessage('first', 'chat')).toBe(false)
  expect(host.cmdChangeEffort('high', 'chat')).toBe(false)
  expect(decline).toHaveBeenCalledTimes(2)
})

it('uses the chat queue with distinct receipt IDs and the engine interrupt command', () => {
  const submitText = vi.fn().mockReturnValue(true)
  const interruptSession = vi.fn()
  const tabManager = { getActiveTabId: () => 'chat', getConnection: () => ({ isIdentityHeld: () => false }), submitText, interruptSession }
  const host = Object.assign(Object.create(BridgeHost.prototype), { tabManager }) as BridgeHost
  expect(host.cmdSendMessage('repeat')).toBe(true)
  host.cmdSendMessage('repeat', 'chat')
  expect(submitText).toHaveBeenCalledTimes(2)
  expect(submitText).toHaveBeenCalledWith('chat', 'repeat', expect.stringMatching(/^[a-f0-9-]{36}$/))
  expect(submitText.mock.calls[0]?.[2]).not.toBe(submitText.mock.calls[1]?.[2])
  expect(host.cmdInterrupt('chat')).toBe(true)
  expect(interruptSession).toHaveBeenCalledWith('chat')
})

it.each(['previous', '', null, 0, {}, 'active', undefined])('guards direct commands against tab changes (%j)', (target) => {
  const invoke = vi.fn(() => true)
  const tabManager = {
    getActiveTabId: () => 'active',
    getConnection: () => ({ selectPermissionMode: invoke, isIdentityHeld: () => false }),
    submitText: invoke,
    interruptSession: invoke,
    changeEffort: invoke,
    changeModel: invoke,
    closeTab: invoke,
  }
  const host = Object.assign(Object.create(BridgeHost.prototype), { tabManager }) as BridgeHost
  const allowed = target === 'active' || target === undefined
  expect(host.cmdSendMessage('hello', target)).toBe(allowed)
  expect(host.cmdChangeEffort('high', target)).toBe(allowed)
  expect(host.cmdChangeModel('model', 'codex', target)).toBe(allowed)
  expect(host.cmdInterrupt(target)).toBe(allowed)
  expect(host.cmdSetPermissionMode('default', target)).toBe(allowed)
  expect(host.cmdCloseSession(target)).toBe(allowed)
  expect(invoke).toHaveBeenCalledTimes(allowed ? 6 : 0)
})

// A KaminIDE chat panel opened or reloaded after the fact gets the latest
// state of every chat back, as a browser view does at workspace:sync: what
// it is doing, its usage, its title, MCP calls still waiting, whether it can
// take a message. Before, only the list, the transcript and the questions came
// back; "working", limits and the title stayed wrong until the next event.

type Frame = { channel: string; args: unknown[] }
let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'host-latest-'))
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

function chatHost() {
  const seen: Frame[] = []
  const view = {
    postMessage: async (frame: Frame) => {
      seen.push(frame)
      return true
    },
  }
  const host = Object.assign(Object.create(BridgeHost.prototype), {
    webviews: new Set([view]),
    webviewRoles: new Map([[view, 'chat']]),
    resync: {
      isHidden: () => false,
      markStale: vi.fn(),
      setVisible: () => false,
    },
    tabManager: { forgetTerminalView: vi.fn() },
    event: { sender: 'sink' },
  }) as unknown as Pick<BridgeHost, 'broadcast'> & {
    onMessage(msg: unknown, source: unknown): Promise<void>
    submissions: NativeSubmissions
  }
  host.submissions = new NativeSubmissions({
    storageDir: () => dir,
    config: () => ({
      serverUrl: 'ws://synthetic.invalid',
      token: 'synthetic-not-a-credential',
    }),
    publish: (channel, ...args) => host.broadcast(channel, ...args),
    entries: () => [],
    chat: (id) => id,
  })
  const reload = async () => {
    seen.length = 0
    await host.onMessage({ kind: 'send', channel: 'jsonl:request-replay', args: [] }, view)
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
  }
  return { host, seen, reload }
}

it('a reloaded chat gets back the latest activity, usage, title and waiting MCP calls', async () => {
  const f = chatHost()
  f.host.broadcast('session:activity', 'tab', { state: 'idle' })
  f.host.broadcast('session:activity', 'tab', { state: 'working' })
  f.host.broadcast('session:usage', 'tab', { contextPercent: 40 })
  f.host.broadcast('session:title', 'tab', 'Fix the parser')
  f.host.broadcast('mcp-activity', 'tab', {
    requestId: 'r1',
    status: 'pending',
  })
  f.host.broadcast('mcp-activity', 'tab', {
    requestId: 'r2',
    status: 'pending',
  })
  f.host.broadcast('mcp-activity', 'tab', { requestId: 'r2', status: 'done' })
  await f.reload()
  const of = (channel: string) => f.seen.filter((frame) => frame.channel === channel).map((frame) => frame.args)
  expect(of('session:activity')).toEqual([['tab', { state: 'working' }]])
  expect(of('session:usage')).toEqual([['tab', { contextPercent: 40 }]])
  expect(of('session:title')).toEqual([['tab', 'Fix the parser']])
  expect(of('mcp-activity')).toEqual([['tab', { requestId: 'r1', status: 'pending' }]])

  f.host.broadcast('tab:closed', 'tab')
  await f.reload()
  expect(
    f.seen.filter((frame) => frame.args[0] === 'tab' && frame.channel.startsWith('session:')),
    'a closed chat has no state left',
  ).toEqual([])
})
