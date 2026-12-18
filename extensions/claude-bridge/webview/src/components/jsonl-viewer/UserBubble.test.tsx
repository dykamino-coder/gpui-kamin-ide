// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { UserEntry } from './UserEntry'
import { activeTabId } from '../../signals/tabs'
import { receiveSubmission, submissions } from '../../signals/submissions'
import type { JsonlEntryData } from '../../types/jsonl'

const action = vi.hoisted(() => vi.fn())
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => ({ submissionAction: action }) }))
const root = document.createElement('div')
const entry = (text: string, id = 'bubble'): JsonlEntryData => ({ type: 'user', uuid: id, submissionId: id,
  timestamp: '2026-12-17T10:00:00Z', message: { role: 'user', content: text } })
afterEach(() => { act(() => render(null, root)); submissions.value = new Map(); action.mockClear() })

it('ends the bubble with one meta line of copy/save then time, and puts the queue controls under it', () => {
  activeTabId.value = 'bubble-tab'
  receiveSubmission('bubble-tab', { id: 'bubble', state: 'queued', actions: ['interrupt', 'cancel', 'push'] } as never)
  act(() => render(<UserEntry entry={entry('Question')} />, root))
  const bubble = root.querySelector('.user-bubble')!
  expect(root.querySelector('[aria-label="User"]')).toBeNull()
  const meta = bubble.querySelector('.user-message-meta')!
  expect(bubble.lastElementChild).toBe(meta)
  expect(meta.firstElementChild!.classList.contains('msg-actions')).toBe(true)
  expect(meta.lastElementChild!.getAttribute('title')).toContain('2026')
  expect(meta.textContent).not.toContain('Queued')
  expect(bubble.querySelector('.submission-status')).toBeNull()
  const status = root.querySelector('.user-message > .submission-status')!
  expect(status.textContent).toContain('Queued')
  const buttons = [...status.querySelectorAll<HTMLButtonElement>('.submission-actions button')]
  expect(buttons.map(button => button.textContent)).toEqual(['Send now', 'Interrupt and send', 'Cancel'])
  buttons.forEach(button => { expect(button.title).not.toBe(''); button.click() })
  expect(action.mock.calls).toEqual(['push', 'interrupt', 'cancel'].map(name => ['bubble-tab', 'bubble', name]))
})

it('does not infer actions absent from the server and numbers queued messages', () => {
  activeTabId.value = 'bubble-tab'
  receiveSubmission('bubble-tab', { id: 'first', state: 'queued', actions: ['cancel'] } as never)
  receiveSubmission('bubble-tab', { id: 'second', state: 'native', actions: [] } as never)
  act(() => render(<UserEntry entry={entry('Second', 'second')} />, root))
  expect(root.textContent).toContain('2 of 2')
  expect(root.querySelector('.submission-actions button')).toBeNull()
  act(() => receiveSubmission('bubble-tab', { id: 'second', state: 'read' }))
  expect(root.textContent).not.toContain('Queued')
  // Delivered: no row is kept for controls that are gone.
  expect(root.querySelector('.submission-status')).toBeNull()
  act(() => receiveSubmission('bubble-tab', { id: 'second', state: 'cancelled' }))
  expect(root.querySelector('.submission-actions button')).toBeNull()
})

it('leaves twenty lines whole and folds twenty-one to ten with persistent expansion', () => {
  const text = Array.from({ length: 21 }, (_, i) => `Line ${i + 1}`).join('\n')
  act(() => render(<UserEntry entry={entry(text.split('\n').slice(0, 20).join('\n'), 'twenty')} />, root))
  expect(root.querySelector('.user-text-toggle')).toBeNull()
  act(() => render(<UserEntry entry={entry(text, 'twenty-one')} />, root))
  expect(root.querySelector('.user-text-toggle')!.textContent).toBe('Expand (21 lines)')
  expect(root.querySelector('[data-folded="true"]')).not.toBeNull()
  act(() => root.querySelector<HTMLButtonElement>('.user-text-toggle')!.click())
  act(() => render(null, root))
  act(() => render(<UserEntry entry={entry(text, 'twenty-one')} />, root))
  expect(root.querySelector('[data-folded="true"]')).toBeNull()
  expect(root.querySelector('.entry-text')!.textContent).toBe(text)
})
