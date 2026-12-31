// @vitest-environment jsdom
// A message left unconfirmed by the last run came before the history of its chat
// and stood in the feed alone, as if the chat had nothing else.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { appendJsonlEntries, forgetJsonlTab } from '../../signals/jsonl'
import { receiveSubmission, submissions } from '../../signals/submissions'
import { activeTabId, tabs } from '../../signals/tabs'
import { JsonlViewer } from './JsonlViewer'
import { longChat, rows } from './long-chat.test-support'

const bridge = vi.hoisted(() => ({
  requestJsonlReplay: vi.fn(), onOlderPage: () => () => {},
  onJsonlStatus: (fn: (tab: string, status: unknown) => void) => { bridge.status = fn; return () => {} },
  status: (() => {}) as (tab: string, status: unknown) => void,
  setLayout() {}, reportBoundTab() {},
}))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridge }))

const { root, frames, layOut } = longChat()
const old = { id: 'old', text: 'Sent yesterday', state: 'uncertain', createdAt: Date.parse('2026-12-31T10:00:00Z') }
const says = (text: string) => !!root.textContent?.includes(text)

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2027-01-01T01:00:00Z') })
  layOut()
  tabs.value = [{ id: 't', label: 'Chat', status: 'connected' }] as never
  activeTabId.value = 't'
  act(() => receiveSubmission('t', old as never))
  act(() => render(<JsonlViewer />, root))
  frames(5)
})
afterEach(() => {
  act(() => render(null, root))
  activeTabId.value = null
  tabs.value = []
  submissions.value = new Map()
  forgetJsonlTab('t')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('waits for the history and then stands in it', () => {
  expect(says('Sent yesterday')).toBe(false)
  act(() => { appendJsonlEntries('t', rows(0, 4)); bridge.status('t', { replayComplete: true }) })
  frames(20)
  expect(says('Sent yesterday')).toBe(true)
})

it('is shown alone when the chat has no history', () => {
  act(() => bridge.status('t', { replayComplete: true }))
  frames(20)
  expect(says('Sent yesterday')).toBe(true)
})

it('is shown without the history when that does not come', () => {
  act(() => { vi.advanceTimersByTime(3_100) })
  frames(5)
  expect(says('Sent yesterday')).toBe(true)
})

it('a message sent now is shown at once', () => {
  act(() => receiveSubmission('t', { id: 'new', text: 'Sent now', state: 'queued', createdAt: Date.now() } as never))
  frames(5)
  expect(says('Sent now')).toBe(true)
})
