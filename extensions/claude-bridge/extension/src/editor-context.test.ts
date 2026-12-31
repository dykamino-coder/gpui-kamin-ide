//! Контекст редактора берётся из пары сессия-вкладка, даже если редактор другой сессии в фокусе.
import { expect, it, vi } from 'vitest'
import { SessionPairs } from './session-pairs'
import { installEditorContext } from './editor-context'

const f = vi.hoisted(() => ({
  sessions: {} as Record<string, unknown>,
  read: undefined as ((event: unknown, tab: string) => unknown) | undefined,
}))
vi.mock('kaminide', () => ({ sessions: f.sessions }))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: { handle: (_name: string, fn: typeof f.read) => { f.read = fn } } }))

const pairs = new SessionPairs()
const chats = { chatOf: (id: string) => pairs.tabs.get(id), sessionOf: (tab: string) => pairs.sessions.get(tab) }
const broadcast = vi.fn()
const file = { path: '/a/example.txt', startLine: 2, endLine: 3, text: 'ab\nxy', ranges: [[2, 3, 2, 5, 2], [3, 3, 3, 5, 2]] }

it('never guesses the editor from window focus on an older host', () => {
  pairs.bind('one', 'a')
  installEditorContext({ broadcast } as never, chats).dispose()
  expect(f.read?.({}, 'a')).toEqual({ tabId: 'a', selection: null })
})

it('serves and publishes only the matching tab, including a file close and a rebind', () => {
  pairs.bind('one', 'a')
  pairs.bind('two', 'b')
  const files = new Map([['one', file]])
  let changed!: (id: string) => void
  f.sessions.getEditorSelection = (id: string) => files.get(id)
  f.sessions.onDidChangeEditorSelection = (fn: typeof changed) => { changed = fn; return { dispose() {} } }
  const sub = installEditorContext({ broadcast } as never, chats)
  expect(f.read?.({}, 'a')).toEqual({ tabId: 'a', selection: file })
  expect(f.read?.({}, 'b')).toEqual({ tabId: 'b', selection: null })
  changed('one')
  pairs.bind('one', 'c')
  expect(f.read?.({}, 'a')).toBeNull()
  files.clear()
  changed('one')
  changed('unknown')
  expect(broadcast.mock.calls).toEqual([['editor-selection', 'a', file], ['editor-selection', 'c', null]])
  sub.dispose()
})
