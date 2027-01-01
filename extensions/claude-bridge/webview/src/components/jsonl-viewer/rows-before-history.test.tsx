// @vitest-environment jsdom
// Rows that draw nothing can come ahead of the history: a mode, a reload of skills by Bridge itself.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'

import { bridge, hostSays } from './host-history.test-support'
import { root, TAB } from './paged-chat.test-support'
import { JsonlViewer } from './JsonlViewer'
import { activeTabId } from '../../signals/tabs'
import { appendJsonlEntries, forgetJsonlTab } from '../../signals/jsonl'

const QUIET = 'No messages yet.'
const comes = (...rows: object[]): void => { act(() => { appendJsonlEntries(TAB, rows as never) }) }
const reload = { type: 'system', subtype: 'local_command', uuid: 'r', content: '<command-name>/reload-skills</command-name>', bridgeMaintenance: true }
const question = { type: 'user', uuid: 'u', _pos: 40, message: { role: 'user', content: 'the question' } }

beforeEach(() => {
  activeTabId.value = TAB
  act(() => render(<JsonlViewer />, root))
})
afterEach(() => forgetJsonlTab(TAB))

it.each([
  ['a row of Bridge', reload],
  ['the first record of the file', { type: 'permission-mode', permissionMode: 'default', _pos: 0 }],
])('does not call a chat empty for %s that came ahead of its history', (_, row) => {
  comes(row)
  expect(root.textContent).toContain('Loading conversation')
  comes(question)
  expect(root.textContent).toContain('the question')
  hostSays(TAB, { replayComplete: true })
  expect(root.textContent).toContain('the question')
})

it('waits for the copy of this computer when the server has nothing newer', () => {
  hostSays(TAB, { status: 'watching', replayComplete: true, copyHoldsMore: true })
  expect(root.textContent).toContain('Loading conversation')
  comes(question)
  expect(root.textContent).toContain('the question')
  hostSays(TAB, { status: 'watching', replayComplete: true })
  expect(root.textContent).toContain('the question')
})

it('calls it empty once the whole history has come', () => {
  comes(reload)
  hostSays(TAB, { replayComplete: true })
  expect(root.textContent).toBe(QUIET)
})

it('does not wait for ever when the history does not come', () => {
  comes(reload)
  act(() => { vi.advanceTimersByTime(20_000) })
  expect(root.querySelector('[role="alert"]')).not.toBeNull()
  act(() => root.querySelector<HTMLButtonElement>('[role="alert"] button')!.click())
  expect(bridge.requestJsonlReplay).toHaveBeenLastCalledWith(TAB)
})
