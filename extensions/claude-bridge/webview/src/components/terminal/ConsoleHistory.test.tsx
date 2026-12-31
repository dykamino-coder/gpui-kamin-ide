// @vitest-environment jsdom
// Before the console draws, the last messages stand in its place. Every start
// showed the CLI's own tags there and called a chat empty that was not read yet.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { appendJsonlEntries, forgetJsonlTab } from '../../signals/jsonl'
import { ConsoleHistory } from './ConsoleHistory'

vi.mock('../../hooks/useBridge', () => ({ useBridge: () => ({}) }))

const root = document.createElement('div')
afterEach(() => { act(() => render(null, root)); forgetJsonlTab('t') })
const user = (uuid: string, content: string) => ({ type: 'user', uuid, message: { role: 'user', content } })

it('shows a command as it was typed and no other tags', () => {
  appendJsonlEntries('t', [
    user('a', '<command-name>/review</command-name>\n  <command-message>review</command-message>\n  <command-args>the last change</command-args>'),
    user('b', '<local-command-stdout>done</local-command-stdout>'),
    user('c', 'What does <command-name> mean here?'),
  ] as never)
  act(() => render(<ConsoleHistory tabId="t" />, root))
  expect(root.textContent).toContain('/review the last change')
  expect(root.textContent).toContain('What does <command-name> mean here?')
  expect(root.textContent).not.toMatch(/command-message|stdout|done/)
})

it('does not call a chat empty before its rows are here', () => {
  act(() => render(<ConsoleHistory tabId="t" />, root))
  expect(root.textContent).toContain('Starting the console…')
  expect(root.textContent).not.toMatch(/no .*messages/i)
})

it('tells the time of the person, not of the server', () => {
  const at = new Date(2027, 0, 1, 0, 33, 43)
  appendJsonlEntries('t', [{ ...user('a', 'Hello'), timestamp: at.toISOString() }] as never)
  act(() => render(<ConsoleHistory tabId="t" />, root))
  expect(root.textContent).toContain('00:33:43')
})
