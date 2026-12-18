// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { SubmissionBadge } from './SubmissionBadge'
import { activeTabId } from '../../signals/tabs'
import { receiveSubmission, submissions } from '../../signals/submissions'
import type { JsonlEntryData } from '../../types/jsonl'
const action = vi.hoisted(() => vi.fn())
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => ({ submissionAction: action }) }))
const root = document.createElement('div')
const entry = { submissionId: 'queue-one' } as JsonlEntryData
function receipt(id: string, actions?: Parameters<typeof receiveSubmission>[1]['actions']) {
  receiveSubmission('tab', { id, text: id, state: 'queued', cancelable: true, actions })
}
function draw() { act(() => render(<SubmissionBadge entry={entry} />, root)) }
afterEach(() => { act(() => render(null, root)); submissions.value = new Map(); action.mockClear(); document.documentElement.lang = '' })
it('uses only advertised actions in safe order, with tooltips and a clock', () => {
  activeTabId.value = 'tab'
  receipt('queue-one', ['cancel', 'interrupt', 'push'])
  draw()
  const buttons = [...root.querySelectorAll('button')]
  expect(buttons.map(b => b.textContent)).toEqual(['Send now', 'Interrupt and send', 'Cancel'])
  expect(buttons.every(b => b.title.length > 10)).toBe(true)
  expect(root.querySelector('.fa-clock')).not.toBeNull()
  buttons.forEach(b => b.click())
  expect(action.mock.calls.map(c => c[2])).toEqual(['push', 'interrupt', 'cancel'])
  act(() => receipt('queue-one', ['cancel']))
  expect([...root.querySelectorAll('button')].map(b => b.textContent)).toEqual(['Cancel'])
  act(() => receipt('queue-one'))
  expect(root.querySelectorAll('button')).toHaveLength(0)
})
it('numbers queued messages and keeps the same reserved footer when delivered', () => {
  activeTabId.value = 'tab'
  receipt('queue-one', ['push', 'cancel'])
  receipt('queue-two', ['cancel'])
  draw()
  expect(root.textContent).toContain('1 of 2')
  const footer = root.firstElementChild
  act(() => render(<SubmissionBadge entry={{ submissionId: 'queue-two' } as JsonlEntryData} />, root))
  expect(root.textContent).toContain('2 of 2')
  draw()
  act(() => receiveSubmission('tab', { id: 'queue-one', state: 'read', uuid: 'canonical' }))
  expect(root.firstElementChild).toBe(footer)
  expect(root.querySelectorAll('button')).toHaveLength(0)
  expect(root.textContent).toBe('')
  // Каноническая строка может перемонтироваться под UUID: место действий сохраняется.
  act(() => render(null, root)); draw()
  expect(root.querySelector('[data-state="read"]')).not.toBeNull()
})
it('removes cancelled receipts from the queue numbering and action surface', () => {
  activeTabId.value = 'tab'
  receipt('queue-one', ['cancel']); receipt('queue-two', ['cancel']); draw()
  act(() => receiveSubmission('tab', { id: 'queue-one', state: 'cancelled' }))
  expect(root.querySelectorAll('button')).toHaveLength(0)
  act(() => render(<SubmissionBadge entry={{ submissionId: 'queue-two' } as JsonlEntryData} />, root))
  expect(root.textContent).not.toContain('2 of 2')
})
it('uses the page locale for queue captions, actions and hints', () => {
  document.documentElement.lang = 'ru'
  activeTabId.value = 'tab'; receipt('queue-one', ['push', 'cancel']); draw()
  expect(root.textContent).toContain('В очереди')
  expect(root.querySelector('button')!.textContent).toBe('Отправить сейчас')
  expect(root.querySelector('button')!.title).toContain('текущий ход')
})
