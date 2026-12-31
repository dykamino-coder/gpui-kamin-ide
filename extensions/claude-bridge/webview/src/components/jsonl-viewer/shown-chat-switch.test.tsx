// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'

const bridge = vi.hoisted(() => ({
  setLayout() {}, onJsonlStatus: () => () => {}, onOlderPage: () => () => {}, requestJsonlReplay() {}, requestOlderPage() {},
  reportBoundTab: vi.fn(), warmSession() {},
}))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridge }))

import { JsonlViewer } from './JsonlViewer'
import { appendJsonlEntries, forgetJsonlTab } from '../../signals/jsonl'
import { applyTabSwitch, previewChat, tabs } from '../../signals/tabs'

const root = document.createElement('div')
afterEach(() => {
  act(() => render(null, root))
  for (const id of ['a', 'b']) forgetJsonlTab(id)
})

// The host lets the keys of the person in by the number of its last switch. A
// chat chosen again while it is still on the screen is said again with the new one.
it('says what it shows after every switch, also to the chat that is here already', () => {
  tabs.value = ['a', 'b'].map((id) => ({ id, status: 'connected' }) as never)
  for (const id of ['a', 'b']) appendJsonlEntries(id, [{ type: 'user', uuid: `u-${id}`, message: { role: 'user', content: `row of ${id}` } } as never])
  act(() => { applyTabSwitch('a', 1, 4) })
  act(() => render(<JsonlViewer />, root))
  expect(bridge.reportBoundTab.mock.lastCall).toEqual(['a', 1, 4])
  act(() => { applyTabSwitch('b', 2, 4); applyTabSwitch('a', 3, 4) })
  expect(bridge.reportBoundTab.mock.lastCall).toEqual(['a', 3, 4])
  bridge.reportBoundTab.mockClear()
  act(() => { applyTabSwitch('b', 4, 4) })
  expect(bridge.reportBoundTab.mock.calls).toEqual([['b', 4, 4]])
})
it('paints a warm chat before the host answers and ignores the earlier click', () => {
  tabs.value = ['a', 'b'].map(id => ({ id, chatKey: 'key-' + id, status: 'connected' }) as never)
  for (const id of ['a', 'b']) appendJsonlEntries(id, [{ type: 'user', uuid: id, message: { role: 'user', content: 'words of ' + id } } as never])
  const painted = vi.fn()
  Object.assign(window, { __kaminPainted: painted })
  act(() => { applyTabSwitch('a', 5, 4) })
  act(() => render(<JsonlViewer />, root))
  bridge.reportBoundTab.mockClear()
  act(() => previewChat('key-b', 'session-b', 6))
  expect(root.textContent).toContain('words of b')
  expect(painted).toHaveBeenCalledWith('session-b', 6, 'b')
  expect(bridge.reportBoundTab).not.toHaveBeenCalled()
  act(() => previewChat('key-a', 'session-a', 7))
  expect(applyTabSwitch('b', 6, 4, { choice: 6 })).toBe(false)
  expect(root.textContent).toContain('words of a')
  act(() => { applyTabSwitch('a', 7, 4, { choice: 7 }) })
  Reflect.deleteProperty(window, '__kaminPainted')
})
