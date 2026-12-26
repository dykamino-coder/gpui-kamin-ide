// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it } from 'vitest'
import type { JsonlEntryData } from '../../types/jsonl'
import { ToolGroupEntry } from './ToolGroupEntry'
import { foldTurnSteps, isTurnSteps, groupConsecutiveToolCalls, type ToolResult } from '@kamin/bridge-client/chat-view'

let clock = 0
const at = () => new Date(Date.UTC(2026, 11, 23, 12, 0, clock++)).toISOString()
const prompt = (): JsonlEntryData => ({ type: 'user', uuid: 'p', timestamp: at(), message: { role: 'user', content: 'do it' } })
const say = (text: string): JsonlEntryData => ({ type: 'assistant', uuid: text, timestamp: at(), message: { role: 'assistant', content: [{ type: 'text', text }] } })
const call = (id: string, name: string, input: unknown = {}, answer = 'ok'): JsonlEntryData[] => [
  { type: 'assistant', uuid: `${id}-call`, timestamp: at(), message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } },
  { type: 'user', uuid: `${id}-result`, timestamp: at(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: answer }] } },
]
const input = { questions: [{ question: 'Replace the old links?', options: [{ label: 'Replace' }, { label: 'Keep' }] }] }

const roots: HTMLElement[] = []
afterEach(() => { for (const root of roots.splice(0)) { render(null, root); root.remove() } })

it.each(['mcp__user-tools__AskUserQuestion', 'mcp__bridge_interactive__AskUserQuestion', 'AskUserQuestion'])(
  'keeps %s out of the burst, so the calls around it fold as steps', name => {
    const rows = groupConsecutiveToolCalls([prompt(), ...call('a', 'PowerShell'), ...call('b', 'PowerShell'), ...call('q', name, input), ...call('c', 'PowerShell'), say('Done')])
    const folded = foldTurnSteps(rows, { working: false }).rows
    expect(folded.map(row => isTurnSteps(row) ? row._turnSteps.steps : row.type)).toEqual(['user', 2, 'tool_group', 1, 'assistant'])
  })

it('a question answered after its call ended stands without a failure: the answer is the message below', () => {
  const rows = groupConsecutiveToolCalls(call('q', 'mcp__bridge__AskUserQuestion', input))
  const root = document.createElement('div')
  document.body.append(root)
  roots.push(root)
  const show = (result: ToolResult) => act(() => render(<ToolGroupEntry entry={rows[0]!} toolResults={new Map([['q', result]])} />, root))
  show({ content: 'Not answered before the chat stopped.', isError: true, unfinished: true })
  expect(root.textContent).toContain('Not answered before the chat stopped.')
  show({ content: '', isError: false, answeredLater: true })
  expect(root.textContent).toContain('Replace the old links?')
  expect(root.textContent).not.toMatch(/No(t| )answer/)
})

it.each([
  ['left when the chat stopped', { content: 'Not answered before the chat stopped.', isError: true, unfinished: true as const }, 'Not answered before the chat stopped.'],
  ['approved', { content: 'The user approved the plan. Check the current permission mode before execution.', isError: false }, 'Approved'],
  ['approved in the CLI', { content: 'User has approved your plan. You can now start coding.\n\n## Approved Plan:\n# Move the links', isError: false }, 'Approved'],
  ['refused', { content: 'The user did not approve the plan. Remain in plan mode; writing is prohibited.', isError: false }, 'Not approved'],
  ['refused in the CLI', { content: "The user doesn't want to proceed with this tool use. The tool use was rejected. To tell you how to proceed, the user said:\nfewer steps", isError: true }, 'Not approved: fewer steps'],
  ['sent back', { content: 'The user did not approve the plan and replied: keep v1.2 links\nRemain in plan mode and revise the plan.', isError: false }, 'Not approved: keep v1.2 links'],
])('a plan %s stands like a question: its name, what came of it, the plan when opened', (_what, result, line) => {
  const rows = groupConsecutiveToolCalls(call('q', 'mcp__bridge__ExitPlanMode', { plan: '# Move the links\n\nStep **one**' }))
  const root = document.createElement('div')
  document.body.append(root)
  roots.push(root)
  act(() => render(<ToolGroupEntry entry={rows[0]!} toolResults={new Map([['q', result]])} />, root))
  const head = root.querySelector('button')!
  expect([...head.querySelectorAll('span > span')].map(part => part.textContent)).toEqual(expect.arrayContaining(['Plan: Move the links', line]))
  expect(root.textContent).not.toMatch(/tool call|failed|Step one/)
  act(() => head.click())
  expect(root.textContent).toContain('Step one')
})

it('shows the question with its answer, and the choices when opened', () => {
  const rows = groupConsecutiveToolCalls(call('q', 'mcp__user-tools__AskUserQuestion', input))
  const root = document.createElement('div')
  document.body.append(root)
  roots.push(root)
  act(() => render(<ToolGroupEntry entry={rows[0]!} toolResults={new Map([['q', { content: 'The user answered: Replace', isError: false }]])} />, root))
  const head = root.querySelector('button')!
  expect(head.textContent).toContain('Replace the old links?')
  expect(head.textContent).not.toContain('The user answered')
  expect(root.textContent).not.toContain('Keep')
  act(() => head.click())
  expect(root.textContent).toContain('Keep')
})
