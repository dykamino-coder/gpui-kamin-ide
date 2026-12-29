// Every open session has a view of its own; what it shows is fed only while it
// is on screen.
import { expect, it, vi } from 'vitest'

const ide = vi.hoisted(() => ({ all: [] as { id: string; open: boolean }[], changed: undefined as (() => void) | undefined }))
vi.mock('kaminide', () => ({ sessions: {
  get all() { return ide.all },
  onDidChangeSessions: (listener: () => void) => { ide.changed = listener; return { dispose() { ide.changed = undefined } } },
} }))
const tell = vi.hoisted(() => vi.fn())
vi.mock('@kamin/bridge-host/one-chat', () => ({ tellChat: tell }))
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
  const views = new ChatViews({ getTabManager: () => ({ acts }) } as never, sessions, (viewId) => {
    named.push(viewId)
    return { dispose: () => { named.splice(named.indexOf(viewId), 1) } }
  })
  const page = (visible: boolean) => {
    let listener = () => {}
    const view = { visible, webview: {}, onDidChangeVisibility: (fn: () => void) => { listener = fn; return { dispose() {} } } }
    return { view: view as never, turn: (on: boolean) => { view.visible = on; listener() } }
  }
  return { views, named, acts, sessions, tabs, page }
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
  expect(tell).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'tab-new')
})