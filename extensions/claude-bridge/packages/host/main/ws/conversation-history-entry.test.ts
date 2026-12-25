import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

// One conversation is one saved history entry however many engines it used
// (live acceptance 1.0.180, K2): the identity a switch gives the chat takes
// over the entry of the identity it continues; a new conversation does not.
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))

import { ConnectionManager } from './kaminide-tab'
import { ConfigStore } from '../config/store'
import type { ConnectionConfig } from '../../shared/types'
import type { BrowserWindow } from '@kaminide/host-compat'
import { TabHooks } from '@kamin/bridge-client/host/tab-hooks'
const tabHooks = new TabHooks()

const roots: string[] = []
const managers: ConnectionManager[] = []
afterEach(() => {
  for (const m of managers.splice(0)) m.disconnect({ endSession: true })
  tabHooks.onConversationId = null
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

function chat(store: ConfigStore) {
  const m = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as ConnectionConfig,
    { isDestroyed: () => false, webContents: { send: vi.fn() } } as unknown as BrowserWindow, 'tab', undefined, undefined, undefined, tabHooks)
  managers.push(m)
  const internal = m as any
  internal.session.link.adopt({ readyState: 1, bufferedAmount: 0, send: vi.fn(), removeAllListeners: vi.fn(), on: vi.fn(), close: vi.fn(), terminate: vi.fn() })
  tabHooks.onConversationId = (_tab, conversationId, continues) => {
    if (conversationId) store.addSavedSession({ conversationId, cwd: '/w', label: 'First request', folderName: 'w',
      model: '', lastActivity: '' }, continues)
  }
  internal.session.dispatchMessage({ type: 'session:created', sessionId: 'live' })
  return (frame: object) => internal.session.dispatchMessage({ type: 'session:conversation-id', sessionId: 'live', ...frame })
}

function store(): ConfigStore {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-history-'))
  roots.push(root)
  return new ConfigStore(root, false)
}

it('an engine switch keeps the chat as one history entry and leaves other chats alone', () => {
  const saved = store()
  saved.addSavedSession({ conversationId: 'other-chat', cwd: '/w', label: 'Other', folderName: 'w', model: '', lastActivity: '' })
  const announce = chat(saved)
  announce({ conversationId: 'claude-native', revision: 1 })
  announce({ conversationId: 'shared-chat', revision: 2, continues: 'claude-native' })
  expect(saved.getSavedSessions().map((s) => s.conversationId)).toEqual(['shared-chat', 'other-chat'])
})

it('a new conversation in the same tab is its own entry', () => {
  const saved = store()
  const announce = chat(saved)
  announce({ conversationId: 'first-thread', revision: 1 })
  announce({ conversationId: 'new-thread', revision: 2 })
  expect(saved.getSavedSessions().map((s) => s.conversationId)).toEqual(['new-thread', 'first-thread'])
})

it('drops the title of the chat left by /clear before the new one is named', () => {
  const titles: string[] = []
  tabHooks.onSessionTitle = (_tab, title) => titles.push(title)
  chat(store())
  const internal = managers.at(-1) as any
  for (const title of ['Fix the parser', '', 'Write the release notes']) internal.session.dispatchMessage({ type: 'session:title', sessionId: 'live', title })
  tabHooks.onSessionTitle = null
  expect(titles).toEqual(['Fix the parser', '', 'Write the release notes'])
})
