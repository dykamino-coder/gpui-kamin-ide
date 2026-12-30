// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { serviceLabel } from '@kamin/bridge-client/chat-view'
import { SystemEntry } from './SystemEntry'

const warning = (content: string) => ({ type: 'system' as const, level: 'warning' as const, content })

it('keeps the startup warning in each chat with the original behind one disclosure', () => {
  const content = 'Hook SessionStart (plugin formatter@sample) failed (timeout): exit 124 Hook timeout after 5000ms.'
  const root = document.createElement('div')
  for (const engine of ['claude', 'antigravity', 'codex'] as const) {
    const entry = { ...warning(content), engine, uuid: engine }
    act(() => render(<SystemEntry key={engine} entry={entry} />, root))
    const details = root.querySelector('details')!
    expect(details.open).toBe(false)
    expect(details.querySelector('summary')!.textContent).toBe('The formatter plugin’s startup hook timed out after 5 seconds. You can keep chatting without it.')
    expect(root.querySelector('.entry-role')).toBeNull()
    details.querySelector('summary')!.click()
    expect(details.open).toBe(true)
    expect(details.querySelector('pre')!.textContent).toBe(content)
  }
  act(() => render(null, root))
})

it.each([
  ['Hook PreToolUse (project) "check.sh" timed out: the tool was not run, because this hook must check it.', 'The tool did not run'],
  ['Hook PostToolUse (user) failed with exit code 1: the tool ran, but its result was withheld from the model, because this hook must check it.', 'The tool ran, but the model did not receive'],
  ['Hook PreToolUse (bridge) timed out: the tool call went on without this check.', 'ran without this check'],
  ['Hook SessionStart (user) failed (error): A startup file or dependency was not found. Check the hook log for details.', 'could not find a file'],
  ['Hook SessionStart (plugin report) gave no execution receipt.', 'could not confirm'],
  ['Hook UserPromptSubmit (project) stopped this message before the model was called; the next message is read together with it: do not send.', 'your next message'],
  ['Hook Notification (project) failed (error): exit 1 {"key":"trace"}', 'Check the hook log'],
  ['Subagent worker-0001 interrupted', 'A subagent was interrupted'],
  ['Engine event history is incomplete (15 early events omitted).', 'Some early events are missing'],
])('explains %s', (content, effect) => {
  const label = serviceLabel(warning(content))
  expect(label).toContain(effect)
  expect(label).not.toMatch(/worker-0001|exit |trace|check\.sh|Hook [A-Z]/)
})
