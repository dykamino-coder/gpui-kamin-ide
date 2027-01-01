// @vitest-environment jsdom
// Rows that draw nothing can come ahead of the history: a mode, a reload of skills by Bridge itself.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'

import { askStartState, noteStartReplay } from '../../lib/start-state'
import { bridge, hostSays } from './host-history.test-support'
import { root, TAB } from './paged-chat.test-support'
import { JsonlViewer } from './JsonlViewer'
import { RestoringContent } from '../layout/EmptyState'
import { activeTabId } from '../../signals/tabs'
import { askedHistory } from '../../signals/tab-load'
import { submissions } from '../../signals/submissions'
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
  hostSays(TAB, { status: 'watching', answered: true })
  expect(root.textContent).toContain('Loading conversation')
  comes(question)
  expect(root.textContent).toContain('the question')
  hostSays(TAB, { replayComplete: true })
  expect(root.textContent).toContain('the question')
})

it('does not show a row of the running turn alone while the history is on its way', () => {
  const said = { type: 'assistant', uuid: 'e', _pos: 50, message: { role: 'assistant', content: [{ type: 'text', text: 'the newest line' }] } }
  comes(said)
  expect(root.textContent).toContain('Loading conversation')
  expect(root.textContent).not.toContain('the newest line')
  comes(question)
  hostSays(TAB, { status: 'watching', answered: true })
  expect(root.textContent).toContain('the question')
  expect(root.textContent).toContain('the newest line')
})

it('does not show it when it came before the chat was drawn at all', () => {
  act(() => render(null, root))
  bridge.requestJsonlReplay.mockClear()
  comes(question)
  askStartState(() => new Promise(() => {}))
  act(() => render(<JsonlViewer />, root))
  expect(bridge.requestJsonlReplay).not.toHaveBeenCalled()
  noteStartReplay(null)
  expect(bridge.requestJsonlReplay).toHaveBeenCalledWith(TAB)
  expect(root.textContent).toContain('Loading conversation')
  expect(root.textContent).not.toContain('the question')
  hostSays(TAB, { status: 'watching', answered: true })
  expect(root.textContent).toContain('the question')
})

it('goes on with the sign of the start of the page when such a row is here first', async () => {
  act(() => render(null, root))
  askedHistory(TAB, false) // a page that begins has asked for nothing
  comes(question)
  askStartState(() => new Promise(() => {}))
  await act(() => render(<RestoringContent />, root))
  vi.advanceTimersByTime(1_000)
  // Each drawing counts, not only the last one: no `act` around the first.
  render(<JsonlViewer />, root)
  expect(root.textContent).not.toContain('the question')
  await act(() => {})
  expect(root.textContent).toContain('Loading conversation')
  const sign = root.querySelector<HTMLElement>('[style*="--quiet"]')!
  expect(parseFloat(sign.style.getPropertyValue('--quiet'))).toBeLessThanOrEqual(0)
})

it('does not ask for the history that the host sends with the start of the page', () => {
  act(() => render(null, root))
  bridge.requestJsonlReplay.mockClear()
  askStartState(() => new Promise(() => {}))
  act(() => render(<JsonlViewer />, root))
  act(() => noteStartReplay(TAB))
  expect(bridge.requestJsonlReplay).not.toHaveBeenCalled()
})

it('shows such a row when the history is late', () => {
  comes(question)
  expect(root.textContent).not.toContain('the question')
  act(() => { vi.advanceTimersByTime(3_000) })
  expect(root.textContent).toContain('the question')
})

it('waits for the copy of this computer when the server has nothing newer', () => {
  hostSays(TAB, { status: 'watching', replayComplete: true, copyEnd: 50 })
  expect(root.textContent).toContain('Loading conversation')
  comes(question)
  expect(root.textContent).toContain('the question')
  hostSays(TAB, { status: 'watching', replayComplete: true })
  expect(root.textContent).toContain('the question')
})

it('does not show what the server added before the copy of this computer is here', () => {
  const answer = { type: 'assistant', uuid: 'e', _pos: 50, message: { role: 'assistant', content: [{ type: 'text', text: 'the newest line' }] } }
  const notice = { type: 'system', subtype: 'turn_interrupted', level: 'error', uuid: 'n', content: 'The app was closed.' }
  hostSays(TAB, { status: 'watching', replayComplete: false })
  hostSays(TAB, { status: 'watching', copyEnd: 50 })
  comes(notice, answer)
  expect(root.textContent).toContain('Loading conversation')
  hostSays(TAB, { status: 'watching', replayComplete: true, copyEnd: 50 })
  expect(root.textContent).toContain('Loading conversation')
  expect(root.textContent).not.toContain('the newest line')
  comes(question)
  expect(root.textContent).toContain('the question')
  expect(root.textContent).toContain('the newest line')
})

it('shows it alone when the copy is late', () => {
  hostSays(TAB, { status: 'watching', copyEnd: 30 })
  comes(question)
  hostSays(TAB, { status: 'watching', replayComplete: true, copyEnd: 30 })
  expect(root.textContent).not.toContain('the question')
  act(() => { vi.advanceTimersByTime(3_000) })
  expect(root.textContent).toContain('the question')
})

it('keeps an old unconfirmed message for its place in the history', () => {
  const sent = { id: 'm', text: 'an old message', state: 'unknown', timestamp: new Date(Date.now() - 76_000_000).toISOString() }
  act(() => { submissions.value = new Map([[TAB, [sent] as never]]) })
  hostSays(TAB, { status: 'watching', replayComplete: true, copyEnd: 50 })
  expect(root.textContent).toContain('Loading conversation')
  expect(root.textContent).not.toContain('an old message')
  comes(question)
  expect(root.textContent).toContain('the question')
  act(() => { submissions.value = new Map() })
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
