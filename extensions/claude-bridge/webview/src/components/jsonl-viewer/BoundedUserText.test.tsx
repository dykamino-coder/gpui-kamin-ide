// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { UserEntry } from './UserEntry'
import { USER_TEXT_PREVIEW_CHARS } from './BoundedUserText'
import type { JsonlEntryData } from '../../types/jsonl'

vi.mock('../../hooks/useBridge', () => ({ useBridge: () => ({}) }))

// A pasted 4.8 MB message drawn whole in its row blocked the page for about a
// second at each render. The row draws the start of a long message and a
// button that draws the rest; a short message is drawn as before.

it('a long user message row draws a bounded preview until Show all', () => {
  const root = document.createElement('div')
  const text = 'PARITY row line\n'.repeat(300_000).trimEnd()
  act(() => render(<UserEntry entry={{ message: { role: 'user', content: text } } as JsonlEntryData} />, root))
  const shown = root.querySelector('.entry-text')!.textContent!
  expect(shown.length).toBeLessThanOrEqual(USER_TEXT_PREVIEW_CHARS + 1)
  expect(text.startsWith(shown.slice(0, -1))).toBe(true)
  expect(root.textContent).toMatch(/Showing the first 16K characters of 4\.6 MB\./)
  const toggle = root.querySelector<HTMLButtonElement>('.user-text-toggle')!
  expect(toggle.textContent).toBe('Show all')
  act(() => toggle.click())
  expect(root.querySelector('.entry-text')!.textContent).toBe(text)
  expect(root.querySelector('.user-text-toggle')!.textContent).toBe('Collapse')
})

it('a short user message row is drawn whole, without a toggle', () => {
  const root = document.createElement('div')
  act(() => render(<UserEntry entry={{ message: { role: 'user', content: 'short question' } } as JsonlEntryData} />, root))
  expect(root.querySelector('.entry-text')!.textContent).toBe('short question')
  expect(root.querySelector('.user-text-toggle')).toBeNull()
})
