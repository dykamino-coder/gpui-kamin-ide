// Every open session has a view of its own; what it shows is fed only while it
// is on screen.
import { expect, it, vi } from 'vitest'

const ide = vi.hoisted(() => ({ all: [] as { id: string; open: boolean; name?: string }[], changed: undefined as (() => void) | undefined,
  active: undefined as { id: string } | undefined, activated: undefined as (() => void) | undefined }))
vi.mock('kaminide', () => ({ sessions: {
  get all() { return ide.all },
  get active() { return ide.active },
  onDidChangeActiveSession: (listener: () => void) => { ide.activated = listener; return { dispose() { ide.activated = undefined } } },
  onDidChangeSessions: (listener: () => void) => { ide.changed = listener; return { dispose() { ide.changed = undefined } } },
} }))
const tell = vi.hoisted(() => ({ tellChat: vi.fn(), tellName: vi.fn(), tellPlace: vi.fn() }))
vi.mock('@kamin/bridge-host/one-chat', () => tell)
import { ChatViews } from './chat-views'

function fixture() {
  const tabs = new Map<string, string>()
  const named: string[] = []
  const acts = { showBeside: vi.fn() }
  const sessions = {
    chatOf: (id: string) => tabs.get(id),
    showBeside: vi.fn((id: string) => { if (!tabs.has(id)) tabs.set(id, `tab-${id}`) }),
    onBound: undefined as ((sessionId: string, tabId: string) => void) | undefined,
  }
  const config = { serverUrl: 'ws://host', token: 't' }
  let saved = (_now: typeof config, _before: typeof config) => {}
  const save = (token: string) => { const before = { ...config }; config.token = token; saved(config, before) }
  const broadcast = vi.fn()
  const getConfigStore = () => ({ get: () => config, onDidChange: (fn: typeof saved) => { saved = fn; return () => { saved = () => {} } } })
  const views = new ChatViews({ getTabManager: () => ({ acts }), getConfigStore, broadcast } as never, sessions, (viewId) => {
    named.push(viewId)
    return { dispose: () => { named.splice(named.indexOf(viewId), 1) } }
  })
  const page = (visible: boolean) => {
    let listener = () => {}
    const view = { visible, webview: {}, onDidChangeVisibility: (fn: () => void) => { listener = fn; return { dispose() {} } } }
    return { view: view as never, turn: (on: boolean) => { view.visible = on; listener() } }
  }
  return { views, named, acts, sessions, tabs, page, save, broadcast }
}

it('names a view for every open session and takes it back when the session closes', () => {
  ide.all = [{ id: 'a', open: true }, { id: 'b', open: false }]
  const f = fixture()
  expect(f.named).toEqual(['claudeBridgeChat.a'])
  ide.all = [{ id: 'a', open: false }, { id: 'b', open: true }]
  ide.changed!()
  expect(f.named).toEqual(['claudeBridgeChat.b'])
  f.views.dispose()
  expect(f.named).toEqual([])
  expect(ide.changed).toBeUndefined()
})

it('opens and feeds the chat of a page only while the page is on screen', () => {
  ide.all = [{ id: 'a', open: true }]
  const f = fixture()
  const { view, turn } = f.page(false)
  const shown = f.views.show('a', view)
  expect(f.sessions.showBeside).not.toHaveBeenCalled()
  turn(true)
  expect(f.acts.showBeside).toHaveBeenLastCalledWith('tab-a', true)
  turn(false)
  expect(f.acts.showBeside).toHaveBeenLastCalledWith('tab-a', false)
  turn(true)
  shown.dispose()
  expect(f.acts.showBeside.mock.calls).toEqual([['tab-a', true], ['tab-a', false], ['tab-a', true], ['tab-a', false]])
})

it('follows the session to another tab and tells the page', () => {
  ide.all = [{ id: 'a', open: true }]
  const f = fixture()
  const { view } = f.page(true)
  f.views.show('a', view)
  f.tabs.set('a', 'tab-new')
  f.sessions.onBound!('a', 'tab-new')
  expect(f.acts.showBeside.mock.calls).toEqual([['tab-a', true], ['tab-a', false], ['tab-new', true]])
  expect(tell.tellChat).toHaveBeenCalledOnce()
  expect(tell.tellChat.mock.calls[0][2].chat()).toBe('tab-new')
})

it('tells the page of a chat its new name, once', () => {
  ide.all = [{ id: 'a', open: true, name: 'Session 1' }]
  const f = fixture()
  f.views.show('a', f.page(true).view)
  ide.changed!()
  expect(tell.tellName).not.toHaveBeenCalled()
  ide.all = [{ id: 'a', open: true, name: 'Harbour' }]
  ide.changed!()
  ide.changed!()
  expect(tell.tellName).toHaveBeenCalledOnce()
  expect(tell.tellName.mock.calls[0][2].name()).toBe('Harbour')
})

it('one page of all asks what concerns the whole program, and every page learns that the token is there', () => {
  ide.all = [{ id: 'a', open: true, name: 'A' }, { id: 'b', open: true, name: 'B' }]
  ide.active = { id: 'a' }
  const f = fixture()
  for (const id of ['a', 'b']) f.views.show(id, f.page(true).view)
  const fronts = () => tell.tellPlace.mock.calls.splice(0).map(([, , one]) => [one.name(), one.front()])
  tell.tellPlace.mockClear()
  ide.active = { id: 'b' }
  ide.activated!()
  expect(fronts()).toEqual([['A', false], ['B', true]])
  f.save('')
  expect(f.broadcast).toHaveBeenLastCalledWith('config-ready', false)
  expect(fronts()).toEqual([['A', false], ['B', true]])
  ide.active = { id: 'a' }
  ide.activated!()
  expect(fronts()).toEqual([['A', true], ['B', false]])
  const late = f.page(false)
  f.views.show('b', late.view)
  late.turn(true)
  expect(fronts(), 'a page off the screen hears it when it is shown').toEqual([['B', false]])
  f.sessions.showBeside.mockClear()
  f.save('new')
  expect(f.broadcast).toHaveBeenLastCalledWith('config-ready', true)
  expect(f.sessions.showBeside.mock.calls, 'the chats open now').toEqual([['a'], ['b']])
  f.views.dispose()
  ide.active = undefined
})
