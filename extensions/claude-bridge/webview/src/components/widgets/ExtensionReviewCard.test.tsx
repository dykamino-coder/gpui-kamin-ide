// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import type { ExtensionReview } from '@kamin/bridge-contracts/extension-review'
const respondPermission = vi.hoisted(() => vi.fn())
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => ({ respondPermission }) }))
import { PermissionWidget } from './PermissionWidget'

afterEach(() => { render(null, document.body); respondPermission.mockClear() })

const review: ExtensionReview = {
  action: 'update', kind: 'plugin', id: 'plugin/lint@shop', name: 'lint', description: 'Finds mistakes', before: '1.0.0', version: '1.2.0', source: 'the marketplace shop',
  holds: { skills: 2, agents: 0, commands: 1, hooks: 2, mcpServers: 1, lspServers: 0 },
  runs: [{ kind: 'hook', name: 'Stop', command: 'first.sh' }, { kind: 'hook', name: 'PreToolUse', command: 'second.sh' }, { kind: 'connector', name: 'docs', command: 'npx docs' }],
  also: [{ id: 'plugin/base@shop', version: '3.0.0', runs: [{ kind: 'hook', name: 'Stop', command: 'base.sh' }] }],
}
const draw = (review: ExtensionReview) => act(() => render(
  <PermissionWidget tabId="tab" request={{ requestId: 'r', toolName: 'ManageBridgeExtension', input: {}, category: 'extension', review }} />, document.body))
const text = () => document.body.textContent!
const button = (name: string) => [...document.querySelectorAll('button')].find(one => one.textContent === name)!

it('shows what changes, how many commands it runs and the first of them, and the rest on request', () => {
  draw(review)
  for (const part of ['Update this plugin?', 'lint', '1.0.0 → 1.2.0', 'Finds mistakes', 'From the marketplace shop', '2 skills, 1 command, 2 hooks, 1 connector (MCP)', 'base@shop 3.0.0', 'It runs on your computer: 4', 'first.sh'])
    expect(text()).toContain(part)
  expect(text()).not.toContain('second.sh')
  act(() => button('Show all 4').click())
  for (const part of ['second.sh', 'npx docs', 'hook Stop of base@shop', 'base.sh']) expect(text()).toContain(part)
  act(() => button('Show the first').click())
  expect(text()).not.toContain('second.sh')
})

it('has no way to allow the next ones, and each button answers its card', () => {
  draw(review)
  expect(button('Always')).toBeUndefined()
  act(() => button('Update').click())
  expect(respondPermission).toHaveBeenLastCalledWith('r', 'allow_once', 'tab')
  render(null, document.body)
  draw({ action: 'remove', kind: 'skill', id: 'skill/tidy', name: 'tidy', runs: [], notes: ['Its files are deleted.'] })
  expect(text()).toContain('Its files are deleted.')
  expect(text()).not.toContain('on your computer')
  act(() => button('Deny').click())
  expect(respondPermission).toHaveBeenLastCalledWith('r', 'deny', 'tab')
})
