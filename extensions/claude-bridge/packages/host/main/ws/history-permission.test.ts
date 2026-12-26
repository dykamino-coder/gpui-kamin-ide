import { flushStateWrites } from '../../state-writer'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// A chat opened from the history runs with the permission it was left with.
// It used to open as a new chat does and asked its engine for Bypass.
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))

import { ConnectionManager } from './kaminide-tab'
import { ConfigStore } from '../config/store'
import { rememberPermission, savedChat, savedOpening } from '../config/saved-chat'
import type { Tab } from '../tabs/tab'
import type { ConnectionConfig } from '../../shared/types'
import type { BrowserWindow } from '@kaminide/host-compat'
import { TabHooks } from '@kamin/bridge-client/host/tab-hooks'

const roots: string[] = []
const managers: ConnectionManager[] = []
afterEach(async () => {
  await flushStateWrites()
  for (const m of managers.splice(0)) m.dispose()
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

function history(): ConfigStore {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-permission-'))
  roots.push(root)
  return new ConfigStore(root, false)
}

const MODES = ['default', 'acceptEdits', 'plan', 'dontAsk', 'bypassPermissions']

/** A connected Claude chat; `opening` when it was opened from the history. */
function chat(store: ConfigStore, conversationId?: string, filed?: string) {
  const saved = conversationId ? savedOpening(store, conversationId).permission : {}
  const { workspacePermission = filed, permissionSelection } = saved
  const hooks = new TabHooks()
  const connection = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic', engine: 'claude' } as ConnectionConfig,
    { isDestroyed: () => false, webContents: { send: vi.fn() } } as unknown as BrowserWindow, 'tab', conversationId,
    workspacePermission, permissionSelection, hooks)
  managers.push(connection)
  const tab = { id: 'tab', config: { cwd: '/w' }, connection, label: 'w', folderName: 'w', conversationId } as unknown as Tab
  hooks.onWorkspacePermission = () => rememberPermission(store, tab)
  hooks.onConversationId = (_tab, id, continues) => {
    if (!id) return
    tab.conversationId = id
    store.addSavedSession(savedChat(tab, id), continues)
  }
  const sent: Array<{ type: string; mode?: string }> = []
  const internal = connection as any
  internal.session.link.adopt({ readyState: 1, bufferedAmount: 0, send: (frame: string) => sent.push(JSON.parse(frame)),
    removeAllListeners: vi.fn(), on: vi.fn(), close: vi.fn(), terminate: vi.fn() })
  internal.session.dispatchMessage({ type: 'session:created', sessionId: 'live' })
  return {
    connection,
    frame: (frame: object) => internal.session.dispatchMessage({ sessionId: 'live', ...frame }),
    runs: (selected: string) =>
      internal.session.dispatchMessage({ type: 'session:claude-permissions', sessionId: 'live', available: MODES, selected }),
    asked: () => sent.filter((frame) => frame.type === 'session:change-claude-permission-mode').map((frame) => frame.mode),
  }
}

describe('permission of a chat opened from the history', () => {
  it('keeps Manual, also in the chat /clear started', () => {
    const store = history()
    const first = chat(store)
    first.runs('bypassPermissions')
    first.frame({ type: 'session:conversation-id', conversationId: 'before-clear', revision: 1 })
    first.connection.selectPermissionMode('ask')
    first.runs('default')
    first.frame({ type: 'session:conversation-id', conversationId: 'after-clear', revision: 2 })

    for (const id of ['before-clear', 'after-clear']) {
      const again = chat(store, id)
      again.runs('default')
      expect(again.asked()).toEqual([])
      expect(again.connection.getWorkspacePermission()).toBe('ask')
    }
  })

  it.each([
    ['default', 'ask'],
    ['acceptEdits', 'acceptEdits'],
    ['dontAsk', 'dontAsk'],
    ['bypassPermissions', 'bypassPermissions'],
  ])('an entry without a permission follows the engine: %s', (native, policy) => {
    const store = history()
    store.addSavedSession({ conversationId: 'old', cwd: '/w', label: 'Old', folderName: 'w', model: '', lastActivity: '' })
    const opened = chat(store, 'old')
    opened.runs(native)
    expect(opened.asked()).toEqual([])
    expect(opened.connection.getWorkspacePermission()).toBe(policy)
    expect(savedOpening(store, 'old').permission).toMatchObject({ workspacePermission: policy })
  })

  // Live on the stand: a chat left in Manual by an older client opened as
  // "Manual · Tools: Bypass".
  it.each([
    ['bypassPermissions', 'default', 'ask'],
    ['bypassPermissions', 'bypassPermissions', 'bypassPermissions'],
    ['ask', 'bypassPermissions', 'ask'],
  ])('a permission filed without a choice (%s) meets the engine in %s: %s', (filed, native, policy) => {
    const opened = chat(history(), 'old', filed)
    opened.runs(native)
    expect(opened.asked()).toEqual([])
    expect(opened.connection.getWorkspacePermission()).toBe(policy)
  })

  // Almost every old chat has this record; nobody chose it.
  it.each([
    ['default', 'ask', []],
    ['bypassPermissions', 'bypassPermissions', []],
    ['plan', 'bypassPermissions', []],
  ])('a default filed as a choice does not push the engine out of %s', (native, policy, asked) => {
    const store = history()
    store.addSavedSession({ conversationId: 'old', cwd: '/w', label: 'Old', folderName: 'w', model: '', lastActivity: '',
      permissionSelection: { workspace: 'bypassPermissions', engine: 'bypassPermissions', origin: 'default' } })
    const opened = chat(store, 'old')
    expect(opened.connection.getPermissionSelection()).toBeUndefined()
    opened.runs(native)
    expect(opened.asked()).toEqual(asked)
    expect(opened.connection.getWorkspacePermission()).toBe(policy)
  })

  it('a choice made before the engine reported its mode wins over it', () => {
    const store = history()
    const opened = chat(store, 'unknown')
    opened.connection.selectPermissionMode('acceptEdits')
    opened.runs('bypassPermissions')
    expect(opened.asked()).toEqual(['acceptEdits'])
  })

  it('a new chat still starts with the default', () => {
    const fresh = chat(history())
    fresh.runs('default')
    expect(fresh.asked()).toEqual(['bypassPermissions'])
  })
})