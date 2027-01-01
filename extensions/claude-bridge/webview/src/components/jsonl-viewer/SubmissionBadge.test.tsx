// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { SubmissionBadge } from './SubmissionBadge'
import { UserEntry } from './UserEntry'
import { activeTabId } from '../../signals/tabs'
import { optimisticSubmission, receiveSubmission, submissions } from '../../signals/submissions'
import { tabActivity } from '../../signals/ui'
import type { JsonlEntryData } from '../../types/jsonl'

const action = vi.hoisted(() => vi.fn())
const draft = vi.hoisted(() => vi.fn())
const putBack = vi.hoisted(() => vi.fn(() => true))
vi.mock('../../lib/draft-owner', async importOriginal => ({
  ...await importOriginal<typeof import('../../lib/draft-owner')>(), returnToDraft: putBack,
}))
const openConsole = vi.hoisted(() => vi.fn())
vi.mock('../../hooks/useBridge', () => ({
  useBridge: () => ({
    submissionAction: action,
    submissionDraft: draft,
    openPermissionConsole: openConsole,
  }),
}))
const root = document.createElement('div')
it('copies an uncertain delivery and its attachments to the input without resending', async () => {
  const value = { text: 'whole message', attachments: [{ path: '/project/a.txt' }] }
  draft.mockResolvedValueOnce(value)
  activeTabId.value = 'tab'
  receiveSubmission('tab', { id: 'copy', text: 'preview', state: 'uncertain', actions: ['dismiss'] })
  act(() => render(<SubmissionBadge entry={{ submissionId: 'copy' } as JsonlEntryData} />, root))
  ;[...root.querySelectorAll('button')].find(button => button.textContent === 'Return to input')!.click()
  await Promise.resolve()
  expect(putBack).toHaveBeenCalledWith('tab', 'submission:copy:restore', value)
  expect(action).not.toHaveBeenCalled()
})
it('renders only server-advertised actions, including an empty or absent list', () => {
  activeTabId.value = 'tab'
  receiveSubmission('tab', {
    id: 'capabilities',
    text: 'question',
    state: 'queued',
    cancelable: true,
    actions: ['cancel', 'push'],
  })
  act(() => render(<SubmissionBadge entry={{ submissionId: 'capabilities' } as JsonlEntryData} />, root))
  expect([...root.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['Send now', 'Cancel'])
  expect(root.querySelector('button[title*="without interrupting"]')).not.toBeNull()
  act(() =>
    receiveSubmission('tab', {
      id: 'capabilities',
      state: 'queued',
      actions: [],
    }),
  )
  expect(root.querySelectorAll('button')).toHaveLength(0)
  receiveSubmission('tab', {
    id: 'legacy',
    text: 'question',
    state: 'queued',
    cancelable: true,
  })
  act(() => render(<SubmissionBadge entry={{ submissionId: 'legacy' } as JsonlEntryData} />, root))
  expect(root.querySelectorAll('button')).toHaveLength(0)
})
it('says when a message given to the running turn is read, and that it went there; a queued one says Queued', () => {
  activeTabId.value = 'tab'
  receiveSubmission('tab', { id: 'cut', text: 'clarify', state: 'queued', actions: ['cancel', 'push'] })
  act(() => render(<SubmissionBadge entry={{ submissionId: 'cut' } as JsonlEntryData} />, root))
  expect(root.querySelector('[role="status"]')!.textContent).toContain('Queued')
  act(() => receiveSubmission('tab', { id: 'cut', state: 'sending', cutIn: true, actions: [] }))
  expect(root.querySelector('[role="status"]')!.textContent).toContain('The agent reads it after the current step')
  act(() => receiveSubmission('tab', { id: 'cut', state: 'read', committed: true, actions: [] }))
  expect(root.querySelector('[role="status"]')!.textContent).toContain('Sent into the running turn')
  expect(root.querySelectorAll('button')).toHaveLength(0)
})
it('sends Dismiss to the receipt owner instead of deleting local state', () => {
  activeTabId.value = 'tab'
  receiveSubmission('tab', {
    id: 'old',
    text: 'old message',
    state: 'uncertain',
    actions: ['dismiss'],
  })
  act(() => render(<SubmissionBadge entry={{ submissionId: 'old' } as JsonlEntryData} />, root))
  ;[...root.querySelectorAll('button')].find((button) => button.textContent === 'Dismiss')!.click()
  expect(action).toHaveBeenCalledExactlyOnceWith('tab', 'old', 'dismiss')
  expect(submissions.value.get('tab')![0].state).toBe('uncertain')
})
it('puts the queue caption, the reason and the actions under the message', () => {
  activeTabId.value = 'tab'
  receiveSubmission('tab', {
    id: 'order',
    text: 'My original question',
    state: 'queued',
    dialogEpoch: 'session:4',
    warning: 'CLI is waiting for your action',
  })
  act(() =>
    render(
      <UserEntry
        entry={
          {
            submissionId: 'order',
            message: { role: 'user', content: 'My original question' },
          } as JsonlEntryData
        }
      />,
      root,
    ),
  )
  const text = root.querySelector('.entry-text')!
  const status = root.querySelector('[role="status"]')!
  expect(text.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(text.compareDocumentPosition(root.querySelector('.submission-actions')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(root.textContent!.indexOf('CLI is waiting')).toBeLessThan(root.textContent!.indexOf('Open terminal'))
})
it('shows the dialog action with its epoch and removes it when that state ends', () => {
  activeTabId.value = 'tab'
  receiveSubmission('tab', {
    id: 'dialog',
    text: 'question',
    state: 'queued',
    actions: ['close-dialog'],
    dialogEpoch: 'session:4',
    warning: 'CLI is waiting for your action',
  })
  act(() => render(<SubmissionBadge entry={{ submissionId: 'dialog' } as JsonlEntryData} />, root))
  expect(root.textContent).toContain('CLI is waiting for your action')
  const button = [...root.querySelectorAll('button')].find((button) => button.textContent?.includes('(Esc)'))!
  expect(button.textContent).toBe('Close panel in terminal (Esc)')
  button.click()
  expect(action).toHaveBeenCalledExactlyOnceWith('tab', 'dialog', 'close-dialog', 'session:4')
  ;[...root.querySelectorAll('button')].find((button) => button.textContent === 'Open terminal')!.click()
  expect(openConsole).toHaveBeenCalledExactlyOnceWith('tab')
  act(() => receiveSubmission('tab', { id: 'dialog', state: 'sending' }))
  expect(root.textContent).not.toContain('(Esc)')
})
it('shows a rebind failure reason and addresses Retry and Cancel to the same ID', () => {
  activeTabId.value = 'tab'
  receiveSubmission('tab', {
    id: 'unknown',
    text: 'message',
    state: 'uncertain',
    retryable: true,
    cancelable: true,
    actions: ['push', 'cancel'],
    warning: 'The previous CLI session ended before delivery was confirmed.',
  })
  act(() => render(<SubmissionBadge entry={{ submissionId: 'unknown' } as JsonlEntryData} />, root))
  expect(root.textContent).toContain('The previous CLI session ended')
  const buttons = [...root.querySelectorAll('button')]
  buttons.find((button) => button.textContent === 'Retry')!.click()
  buttons.find((button) => button.textContent === 'Cancel')!.click()
  expect(action.mock.calls).toEqual([
    ['tab', 'unknown', 'push'],
    ['tab', 'unknown', 'cancel'],
  ])
})
afterEach(() => {
  act(() => render(null, root))
  submissions.value = new Map()
  action.mockClear()
  openConsole.mockClear()
})

it('shows why delivery is waiting without hovering and preserves the addressed actions', () => {
  activeTabId.value = 'tab'
  receiveSubmission('tab', {
    id: 'waiting',
    text: 'message',
    state: 'queued',
    cancelable: true,
    actions: ['cancel', 'push', 'interrupt'],
    warning: 'Waiting for the current terminal input transaction to finish.',
  })
  act(() => render(<SubmissionBadge entry={{ submissionId: 'waiting' } as JsonlEntryData} />, root))
  expect(root.textContent).toContain('Waiting for the current terminal input transaction to finish.')
  const buttons = [...root.querySelectorAll('button')]
  buttons.find((button) => button.textContent === 'Send now')!.click()
  buttons.find((button) => button.textContent === 'Interrupt and send')!.click()
  expect(action.mock.calls).toEqual([
    ['tab', 'waiting', 'push'],
    ['tab', 'waiting', 'interrupt'],
  ])
  act(() =>
    receiveSubmission('tab', {
      id: 'waiting',
      state: 'native',
      cancelable: false,
      actions: ['interrupt'],
    }),
  )
  expect(root.textContent).not.toContain('Waiting for the current terminal')
  expect([...root.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['Interrupt and send'])
})
it('shows no caption for a delivered message and keeps one while it waits', () => {
  activeTabId.value = 'tab'
  receiveSubmission('tab', {
    id: 'delivered',
    text: 'done',
    state: 'queued',
    warning: 'Waiting for the CLI to finish its current turn.',
  })
  receiveSubmission('tab', { id: 'delivered', state: 'read' })
  receiveSubmission('tab', { id: 'pending', text: 'wait', state: 'queued' })
  act(() => render(<SubmissionBadge entry={{ submissionId: 'delivered' } as JsonlEntryData} />, root))
  expect(root.textContent).toBe('')
  act(() => render(<SubmissionBadge entry={{ submissionId: 'pending' } as JsonlEntryData} />, root))
  expect(root.querySelector('[data-state="queued"]')!.textContent).toContain('Queued')
})
it('takes a place under the bubble only while the person can do something about the message', () => {
  activeTabId.value = 'tab'
  receiveSubmission('tab', { id: 'way', text: 'question', state: 'queued', actions: ['cancel'] })
  act(() => render(<SubmissionBadge entry={{ submissionId: 'way' } as JsonlEntryData} />, root))
  const passing = () => /passing/.test(root.querySelector('.submission-status')!.className)
  // A free agent takes it at once: queued so far is only a step of the way.
  expect(passing()).toBe(true)
  act(() => receiveSubmission('tab', { id: 'way', state: 'sending', warning: 'Waiting for the prompt.', actions: ['cancel'] }))
  expect(passing()).toBe(true)
  expect(root.textContent).toContain('Waiting for the prompt.')
  act(() => receiveSubmission('tab', { id: 'way', state: 'sending', cutIn: true, actions: [] }))
  expect(passing()).toBe(false)
  act(() => receiveSubmission('tab', { id: 'way', state: 'uncertain', actions: ['dismiss'] }))
  expect(passing()).toBe(false)
})
it('gives a queued message its place once it really waits', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  try {
    const passing = () => /passing/.test(root.querySelector('.submission-status')!.className)
    const show = (id: string) => {
      act(() => render(null, root))
      act(() => render(<SubmissionBadge entry={{ submissionId: id } as JsonlEntryData} />, root))
    }
    activeTabId.value = 'tab'
    receiveSubmission('tab', { id: 'free', text: 'question', state: 'queued', actions: ['cancel'] })
    show('free')
    expect(passing()).toBe(true)
    act(() => { vi.advanceTimersByTime(400) })
    expect(passing()).toBe(false)
    // Scrolled away and back: it waits as before.
    show('free')
    expect(passing()).toBe(false)
    // Behind a running turn it is known to wait from the start.
    tabActivity.value = new Map([['tab', { rawTitle: '', isWorking: true }]])
    receiveSubmission('tab', { id: 'behind', text: 'next', state: 'queued', actions: ['cancel', 'push'] })
    show('behind')
    expect(passing()).toBe(false)
  } finally {
    tabActivity.value = new Map()
    vi.useRealTimers()
  }
})
it('puts no command in a queue before the host has: it waits for no turn', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  try {
    activeTabId.value = 'tab'
    tabActivity.value = new Map([['tab', { rawTitle: '', isWorking: true }]])
    const status = () => root.querySelector('.submission-status')!
    const show = (id: string) => act(() => render(<SubmissionBadge entry={{ submissionId: id } as JsonlEntryData} />, root))
    const id = optimisticSubmission('tab', '/btw what is 2 plus 2', undefined, ['cancel'])
    show(id)
    expect(status().textContent).not.toContain('Queued')
    expect(status().className).toMatch(/passing/)
    // However long the answer of the host takes.
    act(() => { vi.advanceTimersByTime(5000) })
    expect(status().textContent).not.toContain('Queued')
    expect(status().className).toMatch(/passing/)
    // A message behind it is the first in the queue, not the second.
    act(() => render(null, root))
    show(optimisticSubmission('tab', 'next', undefined, ['cancel']))
    expect(status().textContent).toContain('Queued')
    expect(status().textContent).toContain('1 of 1')
    // The host holds the command, behind a dialog for one: now it does wait.
    act(() => render(null, root))
    const held = optimisticSubmission('tab', '/btw and this', undefined, ['cancel'])
    show(held)
    act(() => receiveSubmission('tab', { id: held, state: 'queued', actions: ['cancel'] }))
    expect(status().textContent).not.toContain('Queued')
    act(() => { vi.advanceTimersByTime(400) })
    expect(status().textContent).toContain('Queued')
    expect(status().className).not.toMatch(/passing/)
  } finally {
    tabActivity.value = new Map()
    vi.useRealTimers()
  }
})
it('has nothing to say under a command that stays in the chat after the CLI ran it', () => {
  activeTabId.value = 'tab'
  const id = optimisticSubmission('tab', '/cost')
  receiveSubmission('tab', { id, state: 'sending' })
  receiveSubmission('tab', { id, state: 'fallback', committed: true })
  act(() => render(<SubmissionBadge entry={{ submissionId: id } as JsonlEntryData} />, root))
  expect(root.innerHTML).toBe('')
})
