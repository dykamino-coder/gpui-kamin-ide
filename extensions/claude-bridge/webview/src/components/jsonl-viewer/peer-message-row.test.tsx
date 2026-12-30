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
    expect(root.querySelector('.service-entry')).not.toBeNull()
    expect(root.querySelector('.user-message')).toBeNull()
    expect(isMainChatUserEntry(entry)).toBe(false)
    act(() => render(null, root))
  }
})

it('names the agent that reported inside a running turn and opens its whole report', () => {
  const report = Array.from({ length: 85 }, (_, i) => `Line ${i + 1} of the report`).join('\n')
  const entry = { type: 'attachment', uuid: 'q', attachment: { type: 'queued_command', commandMode: 'prompt', isMeta: true,
    origin: { kind: 'peer', from: 'repo-reviewer' }, prompt: `<agent-message from="repo-reviewer">\n${report}\n</agent-message>` } } as unknown as JsonlEntryData
  const root = draw(entry)
  expect(root.querySelector('.user-message')).toBeNull()
  expect(root.querySelector('.jsonl-entry-teammate')).not.toBeNull()
  expect(root.textContent).toContain('repo-reviewer')
  expect(root.textContent).not.toContain('<agent-message')
  expect(root.textContent).not.toContain('Line 85')
  act(() => root.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click())
  expect(root.textContent).toContain('Line 85 of the report')
  act(() => render(null, root))
})

it.each(['agent-message', 'system-reminder', 'env'])('keeps every word of a question that quotes a whole <%s>', (tag) => {
  const text = `Why does the chat show <${tag} from="x">hi</${tag}> here?`
  const root = draw({ type: 'user', uuid: 'q2', message: { role: 'user', content: text } } as unknown as JsonlEntryData)
  expect(root.querySelector('.user-message')).not.toBeNull()
  expect(root.textContent).toContain(text)
  act(() => render(null, root))
})

it('still draws the user own prompt as the user bubble', () => {
  const entry = { type: 'user', uuid: 'mine', message: { role: 'user', content: 'Start two subagents' } } as JsonlEntryData
  const root = draw(entry)
  expect(root.querySelector('.jsonl-entry-teammate')).toBeNull()
  expect(isMainChatUserEntry(entry)).toBe(true)
  act(() => render(null, root))
})

it.each([
  ['SYSTEM_MESSAGE: The following is a <SYSTEM_MESSAGE>\n<SYSTEM_MESSAGE>\n[Message] sender=system content=Example\n</SYSTEM_MESSAGE>', undefined],
  ['<SYSTEM_MESSAGE>[Message] sender=system content=Example</SYSTEM_MESSAGE>', 'submission'],
  ['<agent-message from="system">Example</agent-message>', 'submission'],
])('keeps a pasted envelope in the original bubble: %s', (text, submissionId) => {
  const root = draw({ type: 'user', uuid: 'paste', submissionId, message: { content: text } } as JsonlEntryData)
  expect(root.querySelector('.user-message-body')?.textContent).toBe(text)
  act(() => render(null, root))
})
