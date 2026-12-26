// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { expect, it } from 'vitest'
import { prepareJsonlRow } from './JsonlEntry'
import { isMainChatUserEntry } from '../../lib/transcript-roles'
import { isPromptRow } from '@kamin/bridge-client/chat-view'
import type { JsonlEntryData } from '../../types/jsonl'

const id = 'ab12cd34-5678-4abc-9def-012345678901'
it.each(['claude', 'codex', 'antigravity'])('%s renders task updates as compact service rows', engine => {
  for (const status of ['completed', 'failed', 'stopped']) {
    const text = `MCP task ${id} (user-tools/PowerShell) ${status}.`
    const entry = { type: 'user', uuid: `${engine}-${status}`, message: { role: 'user', content: text } } as JsonlEntryData
    expect(isMainChatUserEntry(entry)).toBe(false)
    expect(isPromptRow(entry)).toBe(false)
    const root = document.createElement('div')
    act(() => render(<div>{prepareJsonlRow({ entry })!()}</div>, root))
    expect(root.querySelector('.user-message')).toBeNull()
    expect(root.querySelector('.entry-role')).toBeNull()
    const header = root.querySelector<HTMLButtonElement>('.task-notification-header')!
    expect(header).not.toBeNull()
    expect(header.textContent).toContain('PowerShell')
    expect(header.textContent).toContain(status)
    expect(header.textContent).not.toContain(id)
    act(() => header.click())
    expect(root.querySelector('.task-notification-details')?.textContent).toContain(id)
    act(() => render(null, root))
  }
})

it.each(['claude', 'codex', 'antigravity'])('%s shows a hook that wakes the chat as a notice with its text', engine => {
  const said = 'Stop hook blocking error from command "Stop": a < b fails'
  const content = `<task-notification>\n<summary>Stop hook feedback</summary>\n</task-notification>\n<system-reminder>\n${said}\n</system-reminder>`
  const entry = { type: 'user', uuid: `${engine}-wake`, message: { role: 'user', content } } as JsonlEntryData
  expect(isPromptRow(entry)).toBe(false)
  const root = document.createElement('div')
  act(() => render(<div>{prepareJsonlRow({ entry })!()}</div>, root))
  expect(root.querySelector('.user-message')).toBeNull()
  expect(root.textContent).toContain('Stop hook feedback')
  act(() => root.querySelector<HTMLButtonElement>('.task-notification-header')!.click())
  expect(root.textContent).toContain(said)
  expect(root.textContent).not.toContain('<summary>')
  act(() => render(null, root))
})

it.each(['claude', 'codex', 'antigravity'])('%s keeps queued task envelopes out of user bubbles', engine => {
  const contents = [
    `MCP task ${id} (user-tools/PowerShell) failed.`,
    `<task-notification><task-id>${id}</task-id><status>failed</status><summary>Background task failed</summary></task-notification>`,
  ]
  for (const prompt of contents) {
    const entry = { type: 'attachment', uuid: `${engine}-queued`, attachment: {
      type: 'queued_command', prompt,
    } } as JsonlEntryData
    expect(isPromptRow(entry)).toBe(false)
    const root = document.createElement('div')
    act(() => render(<div>{prepareJsonlRow({ entry })!()}</div>, root))
    expect(root.querySelector('.user-message')).toBeNull()
    expect(root.querySelector('.task-notification-header')).not.toBeNull()
    act(() => render(null, root))
  }
})
