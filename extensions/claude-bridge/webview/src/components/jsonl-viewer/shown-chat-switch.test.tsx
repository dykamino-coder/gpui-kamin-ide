// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'

const bridge = vi.hoisted(() => ({
  setLayout() {}, onJsonlStatus: () => () => {}, onOlderPage: () => () => {}, requestJsonlReplay() {}, requestOlderPage() {},
  reportBoundTab: vi.fn(), warmSession() {},
}))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridge }))

import { failTabLoad, clearTabLoad } from '../../signals/tab-load'
import { JsonlViewer } from './JsonlViewer'
import { appendJsonlEntries, forgetJsonlTab } from '../../signals/jsonl'
import { applyTabSwitch, previewChat, tabs } from '../../signals/tabs'

const root = document.createElement('div')
afterEach(() => {
  act(() => render(null, root))
  Reflect.deleteProperty(window, '__kaminShown')
  Reflect.deleteProperty(window, '__kaminPainted')
  clearTabLoad('c')
  for (const id of ['a', 'b', 'c']) forgetJsonlTab(id)
})

// The host lets the keys of the person in by the number of its last switch. A
// chat chosen again while it is still on the screen is said again with the new one.
it('says what it shows after every switch, also to the chat that is here already', () => {
  tabs.value = ['a', 'b'].map((id) => ({ id, status: 'connected' }) as never)
  for (const id of ['a', 'b']) appendJsonlEntries(id, [{ type: 'user', uuid: `u-${id}`, message: { role: 'user', content: `row of ${id}` } } as never])
  const shown = vi.fn()
  Object.assign(window, { __kaminShown: shown })
  act(() => { applyTabSwitch('a', 1, 4) })
  act(() => render(<JsonlViewer />, root))
  expect(bridge.reportBoundTab.mock.lastCall).toEqual(['a', 1, 4])
  act(() => { applyTabSwitch('b', 2, 4); applyTabSwitch('a', 3, 4) })
  expect(bridge.reportBoundTab.mock.lastCall).toEqual(['a', 3, 4])
  bridge.reportBoundTab.mockClear()
  act(() => { applyTabSwitch('b', 4, 4) })
  expect(bridge.reportBoundTab.mock.calls).toEqual([['b', 4, 4]])
  expect(shown.mock.lastCall).toEqual(['b', 4, 4, true])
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
  expect(painted).toHaveBeenCalledWith('session-b', 6, 'b', true)
  expect(bridge.reportBoundTab).not.toHaveBeenCalled()
  act(() => previewChat('key-a', 'session-a', 7))
  expect(applyTabSwitch('b', 6, 4, { choice: 6 })).toBe(false)
  expect(root.textContent).toContain('words of a')
  act(() => { applyTabSwitch('a', 7, 4, { choice: 7 }) })
})

it('acknowledges an error without timing the old rows still held behind it', () => {
  tabs.value = ['a', 'c'].map(id => ({ id, status: 'connected' }) as never)
  appendJsonlEntries('a', [{ type: 'user', uuid: 'x', message: { role: 'user', content: 'previous' } } as never])
  const shown = vi.fn()
  Object.assign(window, { __kaminShown: shown })
  act(() => { applyTabSwitch('a', 8, 4) })
  act(() => render(<JsonlViewer />, root))
  expect(shown.mock.lastCall).toEqual(['a', 8, 4, true])
  act(() => { failTabLoad('c', 'No history'); applyTabSwitch('c', 9, 4) })
  expect(shown.mock.lastCall).toEqual(['c', 9, 4, false])
  expect(bridge.reportBoundTab.mock.lastCall).toEqual(['c', 9, 4])
})

it('keeps the receipt but skips timing cached messages behind a retry or missing history', () => {
  tabs.value = [
    { id: 'a', status: 'connected' },
    { id: 'b', status: 'connected', retryAttempt: 1 },
    { id: 'c', status: 'connected', resumeNotFound: true },
  ] as never
  for (const id of ['a', 'b', 'c']) {
    appendJsonlEntries(id, [{ type: 'user', uuid: id, message: { role: 'user', content: 'cached' } } as never])
  }
  const shown = vi.fn()
  Object.assign(window, { __kaminShown: shown })
  act(() => { applyTabSwitch('a', 10, 4) })
  act(() => render(<JsonlViewer />, root))
  expect(shown.mock.lastCall).toEqual(['a', 10, 4, true])
  act(() => { applyTabSwitch('b', 11, 4) })
  expect(shown.mock.lastCall).toEqual(['b', 11, 4, false])
  act(() => { applyTabSwitch('c', 12, 4) })
  expect(shown.mock.lastCall).toEqual(['c', 12, 4, false])
})
