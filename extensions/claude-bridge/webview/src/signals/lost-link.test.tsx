// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TabInfo } from '@kamin/bridge-contracts/types'
import { NotSentError } from '@kamin/bridge-browser-client/not-sent'
import { LostLinkNotice } from '../components/chat-header/LostLinkNotice'
import { sendKeys } from '../lib/console-input'
import { installInputDraftPort } from '../lib/input-draft-port'
import { canShowTurnActivity } from './turn-activity'
import { lostLink, workspaceLink } from './lost-link'
import { activeTabId, tabs } from './tabs'

const root = document.createElement('div')
const tab = (more: Partial<TabInfo> = {}) => ({ id: 'a', status: 'connected', ...more }) as TabInfo

beforeEach(() => {
  vi.useFakeTimers()
  tabs.value = [tab(), tab({ id: 'b' })]
  activeTabId.value = 'a'
})
afterEach(() => {
  act(() => render(null, root))
  workspaceLink('open')
  tabs.value = []
  vi.useRealTimers()
})

it('says that nothing gets through, and for how long; the turn is not shown as going on', () => {
  act(() => render(<LostLinkNotice place="chat" />, root))
  expect(root.textContent).toBe('')
  expect(canShowTurnActivity.value).toBe(true)
  act(() => workspaceLink('silent'))
  act(() => { vi.advanceTimersByTime(5000) })
  expect(root.textContent).toContain('No connection to KBridge (5 s)')
  expect(canShowTurnActivity.value).toBe(false)
  act(() => workspaceLink('open'))
  expect(root.textContent).toBe('')
  expect(canShowTurnActivity.value).toBe(true)
})

it('a short break shows nothing; one that goes on is counted from its start', () => {
  for (let i = 0; i < 3; i++) {
    workspaceLink('closed')
    vi.advanceTimersByTime(1500)
    workspaceLink('open')
    vi.advanceTimersByTime(5000)
    expect(lostLink.value).toBeUndefined()
  }
  const since = Date.now()
  workspaceLink('closed')
  vi.advanceTimersByTime(1000)
  workspaceLink('closed') // each attempt to connect
  vi.advanceTimersByTime(1000)
  expect(lostLink.value).toEqual({ to: 'workspace', since })
})

it('the server of a chat is lost for this chat only, through all attempts to connect', () => {
  tabs.value = [tab({ transportFailure: 'timeout' }), tab({ id: 'b' })]
  const since = Date.now()
  expect(lostLink.value).toEqual({ to: 'server', since })
  vi.advanceTimersByTime(20_000)
  for (const more of [{ retryAttempt: 1, nextRetryAt: 1 }, {}, { transportFailure: 'refused' as const }]) {
    tabs.value = [tab({ status: 'connecting', transportFailure: 'timeout', ...more }), tab({ id: 'b' })]
    expect(lostLink.value).toEqual({ to: 'server', since })
  }
  activeTabId.value = 'b'
  expect(lostLink.value).toBeUndefined()
  activeTabId.value = 'a'
  tabs.value = [tab(), tab({ id: 'b' })]
  expect(lostLink.value).toBeUndefined()
})

it('the attempts to connect, with all they report in between, are one break', () => {
  const since = Date.now()
  for (let attempt = 1; attempt < 5; attempt++) {
    for (const more of [
      { status: 'connecting', retryAttempt: attempt }, { status: 'connecting' },
      { status: 'error', transportFailure: 'reset' }, { status: 'disconnected', transportFailure: 'reset' },
    ] as Partial<TabInfo>[]) {
      tabs.value = [tab(more)]
      vi.advanceTimersByTime(200)
    }
  }
  expect(lostLink.value).toEqual({ to: 'server', since })
  tabs.value = [tab({ status: 'connecting', retryAttempt: 5, refusal: 'session-limit' })]
  expect(lostLink.value).toBeUndefined()
})

it('a chat that starts, or was disconnected by the person, has not lost anything', () => {
  for (const status of ['connecting', 'disconnected'] as const) {
    tabs.value = [tab({ status, ...(status === 'disconnected' ? { transportFailure: 'refused' } : {}) })]
    vi.advanceTimersByTime(10_000)
    expect(lostLink.value).toBeUndefined()
  }
})

it('keys of the console that cannot leave this page go to the end of the draft', () => {
  let draft = { text: 'older', attachments: [] as [] }
  installInputDraftPort({ watch: () => () => {}, save() {}, ready: () => true, edit: (_id, change) => { draft = change(draft) as typeof draft } })
  const sendInput = vi.fn()
  const bridge = { sendInput } as unknown as Parameters<typeof sendKeys>[0]
  const type = (...keys: string[]) => keys.forEach(key => sendKeys(bridge, 'a', key))
  type('x')
  expect(sendInput).toHaveBeenCalledWith('a', 'x')
  sendInput.mockImplementation(() => { throw new NotSentError('disconnected') })
  type('l', 's', 't', '\x7f', '\x1b[A')
  expect(draft.text).toBe('older\nls')
  // Not closed yet, and it carries nothing.
  sendInput.mockReset()
  workspaceLink('silent')
  type(' -l')
  expect(draft.text).toBe('older\nls -l')
  type(...Array<string>(9).fill('\x7f'))
  expect(draft.text).toBe('older')
  expect(sendInput).not.toHaveBeenCalled()
})
