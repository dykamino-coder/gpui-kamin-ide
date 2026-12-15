// @vitest-environment jsdom
// A teammate delivery as the current Claude CLI writes it into the main chat:
// an ordinary user record whose text opens with the peer prefix line. Reduced
// from a live run; it rendered as the user's own bubble.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { expect, it } from 'vitest'
import { prepareJsonlRow } from './JsonlEntry'
import { isMainChatUserEntry } from '../../lib/transcript-roles'
import type { JsonlEntryData } from '../../types/jsonl'

const NOTE = 'IMPORTANT: This is NOT from your user — it came from a different Claude session.'
const idle = JSON.stringify({ type: 'idle_notification', from: 'child-a', idleReason: 'available' })
const terminated = JSON.stringify({ type: 'teammate_terminated', message: 'child-c has shut down.' })
const ROWS: Record<string, string> = {
  report: `Another Claude session sent a message:\n<teammate-message teammate_id="child-b" color="green">\nBETA 2\n</teammate-message>\n\n${NOTE}`,
  idle: `Another Claude session sent a message:\n<teammate-message teammate_id="child-a" color="blue">\n${idle}\n</teammate-message>\n\n${NOTE}`,
  system: `Another Claude session sent a message while you were working:\n<teammate-message teammate_id="system">\n${terminated}\n</teammate-message>\n\n${NOTE}`,
}

function draw(entry: JsonlEntryData): HTMLElement {
  const root = document.createElement('div')
  act(() => render(<div>{prepareJsonlRow({ entry })!()}</div>, root))
  return root
}

it.each(Object.entries(ROWS))('draws a teammate %s as a teammate row, not a user bubble', (_kind, text) => {
  for (const content of [text, [{ type: 'text', text }]]) {
    const entry = { type: 'user', uuid: 'peer', message: { role: 'user', content } } as JsonlEntryData
    const root = draw(entry)
    expect(root.querySelector('.jsonl-entry-teammate')).not.toBeNull()
    expect(root.querySelector('.user-message')).toBeNull()
    expect(isMainChatUserEntry(entry)).toBe(false)
    act(() => render(null, root))
  }
})

it('still draws the user own prompt as the user bubble', () => {
  const entry = { type: 'user', uuid: 'mine', message: { role: 'user', content: 'Start two subagents' } } as JsonlEntryData
  const root = draw(entry)
  expect(root.querySelector('.jsonl-entry-teammate')).toBeNull()
  expect(isMainChatUserEntry(entry)).toBe(true)
  act(() => render(null, root))
})
