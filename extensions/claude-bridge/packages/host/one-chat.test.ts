// A page of one chat (the Zen mode): it hears of its own chat only, and cannot
// speak for the window.
import { expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({}))
const ipc = vi.hoisted(() => ({
  emit: vi.fn(),
  hasHandler: () => true,
  invokeHandler: vi.fn(async (channel: string): Promise<unknown> => {
    const tabs = [{ id: 'a' }, { id: 'b' }]
    if (channel === 'view:start') return { tabs, persisted: ['b'], activeTabId: 'b', activeSwitch: { tabId: 'b', seq: 4 }, working: ['a', 'b'], kept: true }
    return channel === 'tab:list' ? tabs : channel === 'tab:get-active' ? 'b' : { revision: 3, tabs }
  }),
}))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: ipc }))

import { pageHostOf, settle, type TestFrame } from './bridge-host.test-support'
import { answerOfChat, tellChat } from './one-chat'

const ONE = { chat: () => 'a', name: () => 'Harbour', editor: () => null, sameAccount: (a: string, b: string) => a === 'a' && b === 'b' }
const LISTED = { id: 'a', name: 'Harbour' }
function pages() {
  const f = pageHostOf({ tabs: {
    getTab: (id: string) => (['a', 'b'].includes(id) ? { id } : undefined),
    getConnection: (id: string) => (['a', 'b'].includes(id) ? {} : undefined),
    tabListSnapshot: () => ({ revision: 3, generation: 1, tabs: [{ id: 'a' }, { id: 'b' }] }),
  } })
  return { ...f, usual: f.attach('chat'), own: f.attach('chat', { one: ONE }) }
}
const told = (page: { seen: TestFrame[] }) => page.seen.map(({ channel, args }) => [channel, args[0]])

it('gives a page of one chat, under the name of its tab, what is of that chat or of none, and the usual page everything', async () => {
  const f = pages()
  f.host.broadcast('session-stats', 'a', {})
  f.host.broadcast('session-stats', 'b', {})
  f.host.broadcast('tab:switched', 'b', 5)
  f.host.broadcast('tab:created', { id: 'b' })
  f.host.broadcast('tab:closed', 'b')
  f.host.broadcast('tab:list-changed', [{ id: 'a' }, { id: 'b' }], 4)
  f.host.broadcast('toast:show', 'hello')
  await settle()
  expect(told(f.own)).toEqual([['session-stats', 'a'], ['tab:list-changed', [LISTED]], ['toast:show', 'hello']])
  expect(f.usual.seen).toHaveLength(7)
})

it('passes account replies on a neighbouring socket without its session events', async () => {
  const f = pages()
  f.host.broadcast('engine-models', 'b', { engine: 'codex', models: [] })
  f.host.broadcast('agent-preferences', 'b', { defaultEngine: 'codex' })
  f.host.broadcast('agent-preferences', 'other-account', { defaultEngine: 'codex' })
  f.host.broadcast('session-restarted', 'b', {})
  await settle()
  expect(told(f.own)).toEqual([['engine-models', 'b'], ['agent-preferences', 'b']])
})

it('keeps the editor snapshot and its changes in the page of their own chat', async () => {
  const f = pages()
  const own = { tabId: 'a', selection: null }
  const other = { tabId: 'b', selection: { path: 'private.ts' } }
  expect(answerOfChat({ one: ONE }, 'get-editor-selection', own)).toBe(own)
  expect(answerOfChat({ one: ONE }, 'get-editor-selection', other)).toBeNull()
  expect(answerOfChat({ one: ONE }, 'get-editor-selection', other.selection)).toBeNull()
  f.host.broadcast('editor-selection', 'a', null)
  f.host.broadcast('editor-selection', 'b', other.selection)
  f.host.broadcast('editor-selection', 'closed', other.selection)
  await settle()
  expect(told(f.own)).toEqual([['editor-selection', 'a']])
})

it('starts such a page on its chat, whichever is in front', async () => {
  const f = pages()
  const ask = async (channel: string) => {
    await f.own.say({ kind: 'invoke', id: 1, channel, args: [], generation: channel })
    await settle()
    return f.own.seen.find((frame) => frame.kind === 'invoke-reply' && frame.generation === channel)?.result
  }
  const start = await ask('view:start')
  expect(start).toMatchObject({ tabs: [LISTED], persisted: [], activeTabId: 'a', working: ['a'], kept: true })
  expect(start).not.toHaveProperty('activeSwitch')
  expect(start).toMatchObject({ editor: { tabId: 'a', selection: null } })
  expect(await ask('tab:list')).toEqual([LISTED])
  expect(await ask('tab:get-active')).toBe('a')
})

it('keeps such a page from choosing the chat of the window or saying which one it shows', async () => {
  const f = pages()
  ipc.emit.mockClear()
  await f.own.say({ kind: 'send', channel: 'tab:switch', args: ['b'] })
  await f.own.say({ kind: 'send', channel: 'chat:bound', args: ['a'] })
  expect(ipc.emit).not.toHaveBeenCalled()
  await f.usual.say({ kind: 'send', channel: 'chat:bound', args: ['b'] })
  expect(ipc.emit).toHaveBeenCalledOnce()
})

it('tells the page of a chat that its session has got another tab', async () => {
  const f = pages()
  tellChat(f.host, f.own.view as never, ONE)
  await settle()
  expect(told(f.own)).toEqual([['tab:list-changed', [LISTED]], ['tab:switched', 'a']])
})