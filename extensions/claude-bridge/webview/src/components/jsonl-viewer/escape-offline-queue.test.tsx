// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { KNOWN_ENGINES } from '@kamin/bridge-contracts/engine-types'
import type { KaminBridgeApi, SubmissionUpdate, TabInfo } from '@kamin/bridge-contracts/types'
import { HOLD_WARNING, RETURNED_BY_ESCAPE } from '@kamin/bridge-client'
import { useGlobalEscapeCancel } from '../../hooks/useGlobalEscapeCancel'
import { activeTabId, tabs } from '../../signals/tabs'
import { appendJsonlEntries, forgetJsonlTab } from '../../signals/jsonl'
import { forgetKept, keptRefusals } from '../../signals/kept-refusals'
import {
  forgetSubmissions, optimisticSubmission, receiveSubmission, setRefusalRestorer, submissions,
} from '../../signals/submissions'
import { JsonlViewer } from './JsonlViewer'

const bridge = vi.hoisted(() => ({
  escapeSession: vi.fn(), sendInput() {}, setLayout() {}, reportBoundTab() {},
  onJsonlStatus: () => () => {}, requestJsonlReplay() {},
}))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridge }))

const tab = 'offline'
const panel = document.createElement('div')
panel.className = 'chat-panel'
const root = document.createElement('div')
panel.append(root)
document.body.append(panel)
const restore = vi.fn()

function Page() {
  useGlobalEscapeCancel(bridge as unknown as KaminBridgeApi)
  return <JsonlViewer />
}

beforeEach(() => {
  vi.useFakeTimers()
  activeTabId.value = tab
  setRefusalRestorer(restore)
  appendJsonlEntries(tab, [{ type: 'user', uuid: 'history', _pos: 0, timestamp: new Date().toISOString(),
    message: { role: 'user', content: 'Previous turn' } }])
})

afterEach(() => {
  act(() => render(null, root))
  activeTabId.value = null
  tabs.value = []
  forgetSubmissions(tab)
  forgetKept(tab)
  forgetJsonlTab(tab)
  setRefusalRestorer(undefined)
  vi.clearAllMocks()
  vi.useRealTimers()
})

it.each(KNOWN_ENGINES.map(e => e.id))('Escape retires the offline row and renumbers the queue for %s', engine => {
  tabs.value = [{ id: tab, engine, status: 'disconnected' } as TabInfo]
  receiveSubmission(tab, { id: 'earlier', text: 'Still on server', state: 'queued' })
  const draft = { text: 'Held while offline', attachments: [] }
  const id = optimisticSubmission(tab, draft.text, draft)
  const held = { id, state: 'queued', warning: HOLD_WARNING } as const
  receiveSubmission(tab, held)
  act(() => render(<Page />, root))
  expect(root.textContent).toContain('2 of 2')
  expect(root.textContent).toContain(HOLD_WARNING)

  // The host kept the text because the user has typed something newer.
  // This notice is the only cancellation the page gets.
  const cancelled: SubmissionUpdate = { id, state: 'cancelled', rejected: true,
    warning: RETURNED_BY_ESCAPE, kept: { bytes: draft.text.length } }
  bridge.escapeSession.mockImplementationOnce(() => receiveSubmission(tab, cancelled))
  act(() => {
    const key = { key: 'Escape', code: 'Escape', cancelable: true }
    document.dispatchEvent(new KeyboardEvent('keydown', key))
    document.dispatchEvent(new KeyboardEvent('keyup', key))
  })
  expect(bridge.escapeSession).toHaveBeenCalledWith(tab, [])
  expect(root.textContent).not.toContain(draft.text)
  expect(root.textContent).not.toContain(HOLD_WARNING)
  expect(root.textContent).toContain('1 of 1')
  expect(keptRefusals.value.get(tab)).toMatchObject([{ id }])
  expect(restore).not.toHaveBeenCalled()

  act(() => render(null, root))
  forgetSubmissions(tab)
  forgetKept(tab)
  receiveSubmission(tab, { ...cancelled, snapshot: true, preview: draft.text })
  receiveSubmission(tab, { ...held, snapshot: true, preview: draft.text })
  act(() => render(<Page />, root))
  expect(root.textContent).not.toContain(draft.text)
  expect(keptRefusals.value.get(tab)).toMatchObject([{ id }])
  act(() => receiveSubmission(tab, { ...cancelled, kept: null }))
  act(() => receiveSubmission(tab, { ...held, snapshot: true }))
  expect(keptRefusals.value.has(tab)).toBe(false)
  expect(root.textContent).not.toContain(HOLD_WARNING)
  expect(restore).not.toHaveBeenCalled()
  expect(submissions.value.get(tab)?.find(row => row.id === id)?.state).toBe('cancelled')
})

it.each([null, { bytes: 5 }, undefined])('settles an Escape receipt with kept=%j exactly once', kept => {
  const draft = { text: 'hello', attachments: [] }
  const id = optimisticSubmission(tab, 'wire text', draft)
  const receipt: SubmissionUpdate = { id, state: 'cancelled', rejected: true, kept }
  receiveSubmission(tab, receipt)
  receiveSubmission(tab, receipt)
  expect(submissions.value.get(tab)?.[0]?.state).toBe('cancelled')
  expect(restore).toHaveBeenCalledTimes(kept === undefined ? 1 : 0)
  if (kept === undefined) expect(restore).toHaveBeenCalledWith(tab, id, draft)
  forgetSubmissions(tab)
  receiveSubmission(tab, { ...receipt, snapshot: true })
  receiveSubmission(tab, { id, state: 'queued', snapshot: true })
  expect(submissions.value.get(tab)?.[0]?.state).toBe('cancelled')
  expect(restore).toHaveBeenCalledTimes(kept === undefined ? 1 : 0)
})

it('drops a resolved notice even after the cancelled receipt left the display window', () => {
  const receipt = { id: 'old', state: 'cancelled', rejected: true } as const
  receiveSubmission(tab, { ...receipt, kept: { bytes: 5 } })
  for (let i = 0; i < 256; i++) receiveSubmission(tab, { id: String(i), state: 'read' })
  expect(submissions.value.get(tab)?.some(row => row.id === receipt.id)).toBe(false)
  expect(keptRefusals.value.has(tab)).toBe(true)
  receiveSubmission(tab, { ...receipt, kept: null })
  receiveSubmission(tab, { id: receipt.id, state: 'queued', snapshot: true })
  expect(keptRefusals.value.has(tab)).toBe(false)
  expect(submissions.value.get(tab)?.some(row => row.id === receipt.id)).toBe(false)
  expect(restore).not.toHaveBeenCalled()
})
