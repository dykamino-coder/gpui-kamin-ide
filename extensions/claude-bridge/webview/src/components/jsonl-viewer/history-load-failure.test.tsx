// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'

const bridgeMock = vi.hoisted(() => {
  const statusListeners: Array<(tabId: string, status: unknown) => void> = []
  return {
    statusListeners,
    setLayout: vi.fn(),
    onJsonlStatus: vi.fn((fn: (tabId: string, status: unknown) => void) => {
      statusListeners.push(fn)
      return () => { statusListeners.splice(statusListeners.indexOf(fn), 1) }
    }),
    onOlderPage: vi.fn(() => () => {}),
    requestJsonlReplay: vi.fn(),
    requestOlderPage: vi.fn(),
    reportBoundTab: vi.fn(),
    closeTab: vi.fn(),
    warmSession: vi.fn(),
    reconnectTab: vi.fn(),
  }
})

vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridgeMock }))

import { JsonlViewer } from './JsonlViewer'
import buttonStyles from '@kamin/bridge-ui/Button.module.css'
import { activeTabId, tabs } from '../../signals/tabs'
import { appendJsonlEntries, clearJsonlEntries, forgetJsonlTab, jsonlEntriesByTab } from '../../signals/jsonl'
import { markOpen, resetOpenTimeline } from '../../signals/open-timeline'
import { boundTabId } from '../../signals/session-binding'
import { clearTabLoad } from '../../signals/tab-load'

import { forgetSubmissions, noteSubmissionRows, optimisticSubmission, receiveSubmission } from '../../signals/submissions'

const root = document.createElement('div')
const TAB = 'tab-failed-load'

function hostSays(status: unknown): void {
  act(() => { for (const fn of [...bridgeMock.statusListeners]) fn(TAB, status) })
}

beforeEach(() => {
  boundTabId.value = null
  activeTabId.value = null
  tabs.value = []
  jsonlEntriesByTab.value = new Map()
  bridgeMock.warmSession.mockClear()
  bridgeMock.reconnectTab.mockClear()
  bridgeMock.requestJsonlReplay.mockClear()
  bridgeMock.reportBoundTab.mockClear()
})

afterEach(() => {
  act(() => render(null, root))
  clearTabLoad(TAB)
  forgetJsonlTab(TAB)
  forgetSubmissions(TAB)
  vi.useRealTimers()
})

it('leaves recovery to the composer when the server cannot resume the chat', () => {
  vi.useFakeTimers()
  activeTabId.value = TAB
  tabs.value = [{ id: TAB, status: 'connecting' } as never]
  act(() => render(<JsonlViewer />, root))
  act(() => { tabs.value = [{ id: TAB, status: 'error', resumeNotFound: true } as never] })
  expect(root.textContent).not.toContain('Loading conversation')
  // The host lifts its loading cover from the recovery actions at once.
  expect(bridgeMock.reportBoundTab).toHaveBeenCalledExactlyOnceWith(TAB)
  act(() => { vi.advanceTimersByTime(45_000) })
  expect(root.querySelector('[role="alert"]')).toBeNull()
  expect(root.textContent).not.toContain('No messages yet.')
  expect(boundTabId.value).toBeNull()
  act(() => { tabs.value = [{ id: TAB, status: 'connected' } as never] })
  hostSays({ replayComplete: true })
  expect(boundTabId.value).toBe(TAB)
  expect(root.textContent).toContain('No messages yet.')
})

it('keeps the sender visible through Codex acceptance, reply and delayed transcript delivery', () => {
  const sent = Date.UTC(2026, 11, 25, 12)
  vi.setSystemTime(sent) // a slow first render must not make the prompt newer than its answer
  tabs.value = [{ id: TAB, engine: 'codex', status: 'connected' } as never]
  activeTabId.value = TAB
  act(() => render(<JsonlViewer />, root))
  hostSays({ replayComplete: true })
  let id = ''
  act(() => { id = optimisticSubmission(TAB, 'привет') })
  const once = () => expect(root.textContent?.match(/привет/g)).toHaveLength(1)
  once()
  act(() => receiveSubmission(TAB, { id, state: 'read' }))
  once()
  act(() => { appendJsonlEntries(TAB, [{
    uuid: 'answer', type: 'assistant', timestamp: new Date(sent + 1000).toISOString(),
    message: { role: 'assistant', content: [{ type: 'text', text: 'ответ' }] }, _ord: 41,
  }]) })
  expect(root.textContent).toMatch(/привет.*ответ/s)
  act(() => receiveSubmission(TAB, { id, state: 'read', committed: true, uuid: 'stored' }))
  once()
  const row = { uuid: 'stored', type: 'user', timestamp: new Date(sent).toISOString(),
    message: { role: 'user', content: 'привет' }, _ord: 40 } as const
  act(() => {
    appendJsonlEntries(TAB, [row])
    noteSubmissionRows(TAB, [row])
  })
  once()
  expect(root.textContent).toMatch(/привет.*ответ/s)
})

describe('JsonlViewer history-load failure', () => {
  it('shows an existing reconnect immediately but lets real replay progress take precedence', () => {
    vi.useFakeTimers()
    tabs.value = [{ id: TAB, label: 'Session', status: 'connecting', retryAttempt: 3 } as never]
    activeTabId.value = TAB
    act(() => render(<JsonlViewer />, root))
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('Reconnect now')
    hostSays({ replayProgress: { sent: 1, total: 4 } })
    expect(root.textContent).toContain('25%')
    expect(root.querySelector('[role="alert"]')).toBeNull()
    hostSays({ replayComplete: true })
    expect(boundTabId.value).toBe(TAB)
  })

  it('keeps the load clock and background tab marks out of the transcript render', () => {
    vi.useFakeTimers()
    tabs.value = [{ id: TAB, label: 'Session', status: 'connected' } as never]
    activeTabId.value = TAB
    act(() => render(<JsonlViewer />, root))
    const rendered = (window as any).__coverDiag
    act(() => { vi.advanceTimersByTime(3_000) })
    expect(root.textContent).toContain('waiting on')
    expect((window as any).__coverDiag).toBe(rendered)
    hostSays({ replayComplete: true })
    const completed = (window as any).__coverDiag
    act(() => markOpen('other-tab', 'activate'))
    expect((window as any).__coverDiag).toBe(completed)
    resetOpenTimeline('other-tab')
  })

  it('offers an immediate reconnect while the host is backing off, then accepts the real replay', () => {
    vi.useFakeTimers()
    tabs.value = [{ id: TAB, label: 'Session', status: 'connecting', retryAttempt: 430, nextRetryAt: Date.now() + 30_000 } as never]
    activeTabId.value = TAB
    act(() => render(<JsonlViewer />, root))
    act(() => { vi.advanceTimersByTime(21_000) })
    const notice = root.querySelector('[role="alert"]')
    expect(notice?.textContent).toContain('Reconnecting to Bridge')
    expect(notice?.textContent).toContain('Check the server address')
    act(() => { tabs.value = [{ ...tabs.value[0]!, transportFailure: 'refused' }] })
    expect(notice?.textContent).toContain('Connection refused.')
    expect(notice?.textContent).toContain('Retrying automatically.')
    expect(notice?.querySelector('button')?.textContent).toContain('Reconnect now')
    act(() => notice?.querySelector('button')?.click())
    expect(bridgeMock.reconnectTab).toHaveBeenCalledExactlyOnceWith(TAB)
    expect(bridgeMock.requestJsonlReplay).toHaveBeenCalledTimes(1)
    expect(boundTabId.value).toBeNull()
    hostSays({ replayComplete: true })
    expect(boundTabId.value).toBe(TAB)
    expect(root.querySelector('[role="alert"]')).toBeNull()
  })

  it('updates the failed replay action when the connection changes without remounting', () => {
    vi.useFakeTimers()
    const setStatus = (status: string) => {
      act(() => { tabs.value = [{ id: TAB, label: 'Session', status, retryAttempt: 4, refusal: 'session-limit' } as never] })
    }
    setStatus('connected')
    activeTabId.value = TAB
    act(() => render(<JsonlViewer />, root))
    act(() => { vi.advanceTimersByTime(21_000) })
    setStatus('connecting')
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('Close another chat')
    setStatus('connected')
    act(() => root.querySelector<HTMLButtonElement>('[role="alert"] button')?.click())
    expect(bridgeMock.reconnectTab).not.toHaveBeenCalled()
    expect(bridgeMock.requestJsonlReplay).toHaveBeenCalledTimes(2)
  })

  it('does not bind an evicted conversation from an earlier background completion', () => {
    tabs.value = [TAB, 'other'].map(id => ({ id, label: id, status: 'connected' } as never))
    activeTabId.value = 'other'
    act(() => render(<JsonlViewer />, root))
    hostSays({ replayComplete: true })
    act(() => clearJsonlEntries(TAB))
    act(() => { activeTabId.value = TAB })
    expect(boundTabId.value).not.toBe(TAB)
    hostSays({ replayComplete: true })
    expect(boundTabId.value).toBe(TAB)
  })

  it('offers Retry as the product secondary button, not a bare browser button', () => {
    vi.useFakeTimers()
    tabs.value = [{ id: TAB, label: 'Session', status: 'connected' } as never]
    activeTabId.value = TAB
    act(() => render(<JsonlViewer />, root))
    // No replay answer at all: the viewer's give-up watchdog declares the
    // real failure this state exists for.
    act(() => { vi.advanceTimersByTime(21_000) })
    vi.useRealTimers()

    const alert = root.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain('History not loaded')
    const button = alert?.querySelector('button')
    expect(button?.textContent).toContain('Retry')
    expect(button?.classList.contains(buttonStyles.btn)).toBe(true)
    expect(button?.classList.contains(buttonStyles.secondary)).toBe(true)
    expect(button?.classList.contains('btn-secondary')).toBe(false)
  })
})

describe('JsonlViewer: an offline chat whose history is on the server', () => {
  it.each([
    { dormant: true, connects: 'warmSession' as const },
    { dormant: false, connects: 'reconnectTab' as const },
  ])('says so, never times out into Retry, and its action connects the chat (%j)', ({ dormant, connects }) => {
    vi.useFakeTimers()
    tabs.value = [{ id: TAB, label: 'Session', status: 'disconnected', dormant } as never]
    activeTabId.value = TAB
    act(() => render(<JsonlViewer />, root))
    expect(bridgeMock.reportBoundTab).not.toHaveBeenCalled()
    hostSays({ status: 'offline', historyOffline: true })
    expect(bridgeMock.reportBoundTab).toHaveBeenCalledExactlyOnceWith(TAB)
    act(() => { vi.advanceTimersByTime(21_000) })

    expect(root.querySelector('[role="alert"]')).toBeNull()
    const state = root.querySelector('[role="status"]')
    expect(state?.textContent).toContain('History not loaded yet')
    expect(state?.textContent).toContain('on the Bridge server')
    const button = state?.querySelector('button')
    expect(button?.textContent).toContain('Load history')

    act(() => button?.click())
    expect(bridgeMock[connects]).toHaveBeenCalledExactlyOnceWith(TAB)
    // Asking the host again could only get the same answer.
    expect(bridgeMock.requestJsonlReplay).toHaveBeenCalledTimes(1)
  })
})

describe('JsonlViewer: a disconnected chat the server did not send', () => {
  const said = { status: 'offline', historyOffline: true, historyPartial: 'unread' }
  const shown = () => {
    tabs.value = [{ id: TAB, label: 'Session', status: 'disconnected', manuallyDisconnected: true } as never]
    activeTabId.value = TAB
    act(() => render(<JsonlViewer />, root))
    bridgeMock.requestJsonlReplay.mockClear()
  }

  it('says under the local copy that messages may be missing, and asks again without connecting', () => {
    shown()
    act(() => { appendJsonlEntries(TAB, [{ uuid: 'q', type: 'user', timestamp: '2026-12-31T10:00:00Z', message: { role: 'user', content: 'kept question' }, _ord: 1 }]) })
    hostSays(said)
    const note = () => root.querySelector('[role="status"]')
    expect(root.textContent).toContain('kept question')
    expect(note()?.textContent).toContain('Messages may be missing')
    act(() => note()?.querySelector('button')?.click())
    expect(bridgeMock.requestJsonlReplay).toHaveBeenCalledExactlyOnceWith(TAB)
    expect(bridgeMock.reconnectTab).not.toHaveBeenCalled()
    hostSays({ ...said, historyPartial: 'reading' })
    expect(note()?.textContent).toContain('Loading the rest of the chat')
    expect(note()?.querySelector('button')?.disabled).toBe(true)
    // A replay begins, and its end says what the chat lacks.
    hostSays({ status: 'watching', replayComplete: false })
    expect(note()).not.toBeNull()
    hostSays({ status: 'watching', replayComplete: true })
    expect(note()).toBeNull()
  })

  it('without a local copy offers to ask again, and connects nothing', () => {
    shown()
    hostSays({ ...said, historyPartial: 'reading' })
    expect(root.querySelector('[role="alert"]')).toBeNull()
    hostSays(said)
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('did not send the history')
    act(() => root.querySelector<HTMLButtonElement>('[role="alert"] button')?.click())
    expect(bridgeMock.requestJsonlReplay).toHaveBeenCalledExactlyOnceWith(TAB)
    expect(bridgeMock.reconnectTab).not.toHaveBeenCalled()
    expect(bridgeMock.warmSession).not.toHaveBeenCalled()
  })
})
