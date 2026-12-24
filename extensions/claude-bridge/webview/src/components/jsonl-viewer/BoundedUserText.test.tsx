// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { UserEntry } from './UserEntry'
import { pendingSubmissionRows } from '../../signals/submission-rows'
import type { Submission } from '../../signals/submissions'
import { measureUserLines, USER_TEXT_PREVIEW_CHARS } from './user-text-lines'
import type { JsonlEntryData } from '../../types/jsonl'

vi.mock('../../hooks/useBridge', () => ({ useBridge: () => ({}) }))

it('measures wrapped preview lines in place without writing a hidden copy', () => {
  const node = document.createElement('div')
  node.style.lineHeight = '18.5px'
  node.getBoundingClientRect = () => ({ width: 220, height: 388.5 } as DOMRect)
  const append = vi.spyOn(document.body, 'append')
  const measured = vi.fn()
  try {
    measureUserLines(node, 'wrapped '.repeat(60), measured)()
    expect(measured).toHaveBeenCalledWith(21, 18.5)
    expect(append).not.toHaveBeenCalled()
  } finally {
    append.mockRestore()
  }
})

it('uses the observed size for wrapped lines without triggering a synchronous layout', () => {
  const node = document.createElement('div')
  node.style.lineHeight = '19px'
  node.getBoundingClientRect = () => { throw new Error('unexpected layout read') }
  const measured = vi.fn()
  measureUserLines(node, 'wrapped '.repeat(60), measured, { width: 198, height: 399 })()
  expect(measured).toHaveBeenCalledWith(21, 19)
})

// A pasted 4.8 MB message drawn whole in its row blocked the page for about a
// second at each render. The row draws the start of a long message and a
// button that draws the rest; a short message is drawn as before.

it('a long user message row draws a bounded preview until expanded', () => {
  const root = document.createElement('div')
  const text = 'PARITY row line\n'.repeat(300_000)
  act(() => render(<UserEntry entry={{ message: { role: 'user', content: text } } as JsonlEntryData} />, root))
  const shown = root.querySelector('.entry-text')!.textContent!
  expect(shown.length).toBeLessThanOrEqual(USER_TEXT_PREVIEW_CHARS + 1)
  expect(text.startsWith(shown.slice(0, -1))).toBe(true)
  const toggle = root.querySelector<HTMLButtonElement>('.user-text-toggle')!
  expect(toggle.textContent).toMatch(/^Expand \(30000\d lines\)$/)
  act(() => toggle.click())
  expect(root.querySelector('.entry-text')!.textContent).toBe(text)
  expect(root.querySelector('.user-text-toggle')!.textContent).toBe('Collapse')
})

it('shows the file handoff only for flagged receipts and restored messages', () => {
  const root = document.createElement('div')
  const text = 'ordinary text with a bridge-upload:// reference'
  const [pending] = pendingSubmissionRows([], [
    { id: 'qa', state: 'read', text, sentAsFile: true } as Submission,
  ])
  const restored = { type: 'user', message: { role: 'user', content: text } } as JsonlEntryData
  for (const entry of [pending, { ...restored, sentAsFile: true }, restored]) {
    act(() => render(<UserEntry entry={entry} />, root))
    expect(root.querySelector('.user-message-meta')!.textContent!.includes('Sent as a file')).toBe(entry !== restored)
    expect(root.querySelector('.entry-text')!.textContent).toBe(text)
  }
})

it('a short user message row is drawn whole, without a toggle', () => {
  const root = document.createElement('div')
  act(() => render(<UserEntry entry={{ message: { role: 'user', content: 'short question' } } as JsonlEntryData} />, root))
  expect(root.querySelector('.entry-text')!.textContent).toBe('short question')
  expect(root.querySelector('.user-text-toggle')).toBeNull()
})
