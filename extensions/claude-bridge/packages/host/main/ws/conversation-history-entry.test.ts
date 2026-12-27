import { flushStateWrites } from '../../state-writer'
import { setTimeout as delay } from 'node:timers/promises'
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
afterEach(async () => {
  await flushStateWrites()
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

it('processes another chat while a title update waits three seconds for fsync', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'title-sync-'))
  const config = new ConfigStore(root)
  const hooks = new TabHooks()
  const sent: any[] = []
  const open = (id: string) => {
    const manager = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' },
      { isDestroyed: () => false, webContents: { send: vi.fn() } } as never, id, undefined, undefined, undefined, hooks)
    const { session } = manager as any
    session.connection.state = { status: 'authenticated' }
    session.link.adopt({ readyState: 1, bufferedAmount: 0, send: (s: string) => sent.push(JSON.parse(s)),
      removeAllListeners: vi.fn(), on: vi.fn(), close: vi.fn(), terminate: vi.fn() })
    session.dispatchMessage({ type: 'session:created', sessionId: id })
    return { manager, receive: (frame: object) => session.dispatchMessage({ sessionId: id, ...frame }) }
  }
  const first = open('a'), second = open('b')
  const rename = vi.spyOn(fs.promises, 'rename')
  const save = (title: string) => config.addSavedSession({
    conversationId: 'a', label: title, cwd: '/w', folderName: 'w', model: '', lastActivity: '',
  })
  hooks.onConversationId = () => save('Untitled')
  hooks.onSessionTitle = (_, title) => save(title)
  let begin!: () => void, finish!: () => void
  const started = new Promise<void>(resolve => { begin = resolve })
  const finished = new Promise<void>(resolve => { finish = resolve })
  let start = 0, end = 0
  const sync = fs.fsyncSync
  vi.spyOn(fs, 'fsyncSync').mockImplementationOnce(fd => {
    start = performance.now(); begin()
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000)
    sync(fd)
    end = performance.now(); finish()
  })
  const openFile = fs.promises.open
  vi.spyOn(fs.promises, 'open').mockImplementation(async (...args) => {
    const handle = await openFile(...args)
    if (String(args[0]).includes('bridge-config.json.') && !start) {
      const flush = handle.sync.bind(handle)
      handle.sync = async () => {
        start = performance.now(); begin()
        await delay(3000)
        await flush()
        end = performance.now(); finish()
      }
    }
    return handle
  })
  let last = performance.now(), maximum = 0, ticks = 0
  const pulse = setInterval(() => {
    const now = performance.now()
    if (start && !end) ticks++
    maximum = Math.max(maximum, now - last)
    last = now
  }, 2)
  try {
    first.receive({ type: 'session:conversation-id', conversationId: 'a', revision: 1 })
    expect(config.getSavedSessions()[0]?.label).toBe('Untitled')
    await Promise.resolve()
    first.receive({ type: 'session:title', title: 'New title' })
    await started
    second.receive({ type: 'jsonl:entries', entries: [{ _pos: 1, type: 'assistant',
      message: { content: [{ type: 'tool_use', name: 'Read', id: 'read-1' }] } }] })
    expect(second.manager.toolUsageEntries('Read')).toHaveLength(1)
    second.manager.submitText('reply', 'second')
    expect(sent).toContainEqual(expect.objectContaining({ type: 'session:submitText', data: 'reply' }))
    const reply = performance.now()
    await finished
    await delay(10)
    clearInterval(pulse)
    await vi.waitFor(() => expect(new ConfigStore(root).getSavedSessions()[0]?.label).toBe('New title'))
    console.log('Maximum heartbeat gap (ms)', maximum)
    expect(ticks).toBeGreaterThan(10)
    expect(reply).toBeLessThan(end)
    expect(rename).toHaveBeenCalledTimes(1)
  } finally {
    clearInterval(pulse)
    vi.restoreAllMocks()
    first.manager.dispose()
    second.manager.dispose()
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 10000)
