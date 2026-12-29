// @vitest-environment jsdom
// The person sends a message while he reads far above the end of the chat: he waits
// for the message and its answer, so the feed goes to its end (INC-2026-0374).
// Nothing that others write moves him.
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { appendJsonlEntries, archivedRange, forgetJsonlTab, setArchivedView } from '../../signals/jsonl'
import { restorePlaces, save, tabScrollMemory } from '../../signals/scroll-memory'
import { receiveSubmission, submissions } from '../../signals/submissions'
import { activeTabId, tabs } from '../../signals/tabs'
import { chatAtBottom } from '../../signals/ui'
import { useTabSend, type TabSendHandle } from '../input-bar/useTabSend'
import { JsonlViewer } from './JsonlViewer'
import { longChat, row, rows } from './long-chat.test-support'

type Listener = (tab: string, page: unknown) => void
const bridge = vi.hoisted(() => ({
  listeners: new Set<Listener>(),
  loadOlderPage: vi.fn(), loadSegment: vi.fn(), submitText: vi.fn(), requestJsonlReplay: vi.fn(),
  onOlderPage(fn: Listener) {
    bridge.listeners.add(fn)
    return () => { bridge.listeners.delete(fn) }
  },
  onJsonlStatus: (fn: Listener) => { bridge.status = fn; return () => {} },
  status: (() => {}) as Listener,
  setLayout() {}, reportBoundTab() {},
}))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridge }))

const TAB = 'own'
const TOTAL = 318
const HELD = 162
const { root, panel, visible, frames, layOut } = longChat()
let send: TabSendHandle
function Composer() {
  send = useTabSend(bridge as unknown as KaminBridgeApi)
  return null
}

function readerPart(settle = 20): void {
  act(() => {
    for (const receive of [...bridge.listeners]) receive(TAB, { beforePos: 4800, nextPos: 0, records: rows(0, 48) })
  })
  frames(settle)
}
const write = (n: number) => { act(() => { appendJsonlEntries(TAB, [row(n)]) }); frames(10) }
const sendOwn = (tab = TAB) => { act(() => send.sendToTerminal(tab, 'My own message')); frames(20) }
const atOwnMessage = () => !!root.textContent?.includes('My own message') && chatAtBottom.peek()

/** The first messages are on the screen; a gap lies between them and the newest ones. */
beforeEach(() => {
  vi.useFakeTimers()
  layOut()
  tabs.value = [{ id: TAB, label: 'Long chat', status: 'connected' }, { id: 'other', label: 'Other', status: 'connected' }] as never
  activeTabId.value = TAB
  restorePlaces([[TAB, { scrollTop: 0, atBottom: false, changedAt: 1, anchor: { key: 'q0', offset: 0, span: [0, 4800] } }]])
  act(() => render(<><JsonlViewer /><Composer /></>, root))
  appendJsonlEntries(TAB, rows(TOTAL - HELD, TOTAL))
  act(() => bridge.status(TAB, { replayComplete: true }))
  frames(20)
})
afterEach(() => {
  act(() => render(null, root))
  save()
  activeTabId.value = null
  tabs.value = []
  submissions.value = new Map()
  setArchivedView(TAB, null)
  forgetJsonlTab(TAB)
  tabScrollMemory.clear()
  for (const call of [bridge.loadOlderPage, bridge.submitText, bridge.requestJsonlReplay]) call.mockReset()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('shows an own message at the end, over a part that is not loaded, and follows the answer', () => {
  readerPart()
  expect(visible()[0]).toBe('q0')
  const asked = bridge.loadOlderPage.mock.calls.length
  sendOwn()
  expect(atOwnMessage()).toBe(true)
  expect(visible()).toContain('q' + (TOTAL - 1))
  expect(tabScrollMemory.get(TAB)?.atBottom).toBe(true)
  expect(bridge.loadOlderPage).toHaveBeenCalledTimes(asked)
  write(TOTAL)
  expect(visible()).toContain('q' + TOTAL)
})

it('leaves a reader who scrolled away after his message where he is', () => {
  readerPart()
  sendOwn()
  act(() => {
    panel.dispatchEvent(new WheelEvent('wheel', { deltaY: -900 }))
    panel.scrollTop -= 2000
    panel.dispatchEvent(new Event('scroll'))
  })
  frames(20)
  const place = visible()[0]
  write(TOTAL)
  expect(visible()[0]).toBe(place)
  expect(visible()).not.toContain('q' + TOTAL)
})

it('does not move for a message of another window, an answer or a message to another chat', () => {
  readerPart()
  act(() => receiveSubmission(TAB, { id: 'theirs', text: 'From another window', state: 'queued' }))
  write(TOTAL)
  sendOwn('other')
  expect(visible()[0]).toBe('q0')
  expect(tabScrollMemory.get(TAB)?.anchor?.key).toBe('q0')
})

it('stays at the end when the message comes back refused', () => {
  readerPart()
  sendOwn()
  const id = bridge.submitText.mock.calls[0]![2] as string
  act(() => receiveSubmission(TAB, { id, text: 'My own message', state: 'cancelled', rejected: true }))
  frames(20)
  expect(visible()).toContain('q' + (TOTAL - 1))
  expect(chatAtBottom.peek()).toBe(true)
})

it('keeps the place when nothing was sent', () => {
  readerPart()
  bridge.submitText.mockImplementation(() => { throw new Error('closed') })
  expect(() => act(() => send.sendToTerminal(TAB, 'My own message'))).toThrow('closed')
  frames(20)
  expect(visible()[0]).toBe('q0')
})

it('gives up the place that is still being read', () => {
  sendOwn()
  expect(atOwnMessage()).toBe(true)
  readerPart()
  frames(20)
  expect(visible()).toContain('q' + (TOTAL - 1))
  expect(tabScrollMemory.get(TAB)?.atBottom).toBe(true)
})

// A message held until the chat has loaded goes in the first frames of it.
it('goes to the end while the chat is still being put at its place', () => {
  readerPart(1)
  expect(visible()[0]).toBe('q0')
  sendOwn()
  expect(visible()).toContain('q' + (TOTAL - 1))
  expect(tabScrollMemory.get(TAB)?.atBottom).toBe(true)
})

it('goes from an earlier conversation of the chat to the current one', () => {
  readerPart()
  act(() => setArchivedView(TAB, '', new Date(1.8e12 + 40_000).toISOString()))
  frames(5)
  sendOwn()
  expect(archivedRange(TAB)).toBeUndefined()
  expect(bridge.requestJsonlReplay).toHaveBeenCalledWith(TAB)
  expect(chatAtBottom.peek()).toBe(true)
})
