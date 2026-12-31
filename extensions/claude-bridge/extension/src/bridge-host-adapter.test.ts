import { describe, expect, it, vi } from 'vitest'
const ipc = vi.hoisted(() => ({ emit: (..._args: unknown[]) => {}, invokeHandler: vi.fn(), hasHandler: vi.fn(() => true) }))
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

// What only the KaminIDE adapter adds to the core: the palette commands and
// the frames its shell gives again after a restart. The core's own routing
// is tested beside it (packages/host/bridge-host-*.test.ts).
import { BridgeHost } from './bridge-host'
import { filingHostOf, pageHostOf } from '@kamin/bridge-host/bridge-host.test-support'

const filingHost = (dir: string) => filingHostOf<BridgeHost>(dir, BridgeHost)

it('exposes the missing conversation to native callers and refuses sends before submission', () => {
  const conn = {
    isIdentityHeld: () => true, getEngine: () => 'claude', getLastModel: () => null, lastEffort: null,
    getExtendedState: () => ({ status: 'error', resumeNotFound: true, error: 'private diagnostic' }),
  }
  const tabManager = { getActiveTabId: () => 'chat', getConnection: () => conn, getTab: () => ({ connection: conn }), acts: { submitText: vi.fn() } }
  const host = Object.assign(Object.create(BridgeHost.prototype), { tabManager }) as BridgeHost
  expect(host.cmdGetSessionInfo()).toEqual({ tabId: 'chat', engine: 'claude', model: null, effort: null, status: 'error', resumeNotFound: true })
  expect(host.cmdSendMessage('hello', 'chat')).toBe(false)
  expect(host.regenerateTitle('chat')).toBe(false)
  expect(tabManager.acts.submitText).not.toHaveBeenCalled()
})

it('rejects malformed model and engine ids without falling back to the active engine', () => {
  const changeModel = vi.fn()
  const tabManager = { getActiveTabId: () => 'chat', getConnection: () => ({}), acts: { changeModel } }
  const host = Object.assign(Object.create(BridgeHost.prototype), { tabManager }) as BridgeHost
  expect(host.cmdChangeModel('opus', 'bad engine')).toBe(false)
  expect(host.cmdChangeModel('invalid id', 'claude')).toBe(false)
  expect(host.cmdChangeModel('opus[1m]')).toBe(true)
  expect(changeModel).toHaveBeenCalledExactlyOnceWith('chat', 'opus[1m]', undefined)
})

it('reports a rejected prompt or effort instead of confirming the presence of a tab', () => {
  const decline = vi.fn(() => false)
  const tabManager = { getActiveTabId: () => 'chat', getConnection: () => ({ isIdentityHeld: () => false }), acts: { submitText: decline, changeEffort: decline } }
  const host = Object.assign(Object.create(BridgeHost.prototype), { tabManager }) as BridgeHost
  expect(host.cmdSendMessage('first', 'chat')).toBe(false)
  expect(host.cmdChangeEffort('high', 'chat')).toBe(false)
  expect(decline).toHaveBeenCalledTimes(2)
})

it('uses the chat queue with distinct receipt IDs and the engine interrupt command', () => {
  const submitText = vi.fn().mockReturnValue(true)
  const interruptSession = vi.fn()
  const tabManager = { getActiveTabId: () => 'chat', getConnection: () => ({ isIdentityHeld: () => false }), acts: { submitText, interruptSession } }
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
    acts: { submitText: invoke, interruptSession: invoke, changeEffort: invoke, changeModel: invoke },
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

describe('BR-24 actual BridgeHost.onMessage route', () => {
  it('a call replayed after a restart still runs once (a draft save must not be lost); a page notice does not', async () => {
    const f = pageHostOf<BridgeHost>({ Host: BridgeHost })
    const { say } = f.attach()
    ipc.invokeHandler.mockClear()
    ipc.invokeHandler.mockResolvedValueOnce('saved')
    await say({ kind: 'invoke', id: 1, channel: 'workspace:draft:update', generation: 'before-restart', args: [{}], __kaminReplayed: true })
    await say({ kind: 'invoke-diagnostic', id: 1, channel: 'workspace:draft:update', generation: 'before-restart', stage: 'renderer-sent', __kaminReplayed: true })
    expect(ipc.invokeHandler).toHaveBeenCalledTimes(1)
    expect(f.records.map(record => record.stage)).not.toContain('renderer-sent')
  })
})

it('sends a frame replayed after a restart to the tab that shows its chat now, and drops one whose chat is closed', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'host-submissions-'))
  const emit = vi.spyOn(ipc, 'emit')
  try {
    const { host, page } = await filingHost(dir)
    host.setReplayedTabResolver((tabId) => (tabId === 'old-tab' ? 'tab-1' : tabId === 'old-closed' ? null : undefined))
    await page.say({ kind: 'send', channel: 'pty-submit-text', args: ['old-tab', 'sent before the close', 'r1'], __kaminReplayed: true })
    await page.say({ kind: 'send', channel: 'pty-submit-text', args: ['old-closed', 'chat closed since', 'r2'], __kaminReplayed: true })
    await page.say({ kind: 'invoke-diagnostic', id: 1, channel: 'x', generation: 'old', stage: 'renderer-sent', __kaminReplayed: true })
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
    const { host, page } = await filingHost(dir)
    host.setReplayedTabResolver((tabId) => (tabId === 'old-tab' ? 'tab-1' : undefined))
    for (const [channel, args] of [
      ['change-model', ['old-tab', 'claude-opus-5-5', 'claude']],
      ['change-effort', ['old-tab', 'low']],
      ['session:interrupt', ['old-tab', []]],
    ] as const)
      await page.say({ kind: 'send', channel, args: [...args], __kaminReplayed: true })
    expect(emit.mock.calls.map(([channel]) => channel)).toEqual([])
  } finally {
    emit.mockRestore()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

it('defers old Enter frames to their living composer even before replay is marked', async () => {
  const getConnection = () => ({ getState: () => ({ authority: 'replacement' }) })
  const fixture = pageHostOf<BridgeHost>({ Host: BridgeHost, tabs: { getConnection } })
  const { say } = fixture.attach()
  const emit = vi.spyOn(ipc, 'emit')
  try {
    const enter = { kind: 'send', channel: 'pty-submit-text', args: ['tab', 'the entire message', 'stable-id'] }
    await say({ ...enter, nativeAuthority: 'old' })
    await say({ ...enter, nativeAuthority: 'old', __kaminReplayed: true })
    expect(emit).not.toHaveBeenCalled()
    await say({ ...enter, nativeAuthority: 'replacement' })
    expect(emit).toHaveBeenCalledExactlyOnceWith(enter.channel, expect.anything(), ...enter.args)
  } finally {
    emit.mockRestore()
  }
})
