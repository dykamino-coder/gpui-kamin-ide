// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
const f = vi.hoisted(() => ({ respond: vi.fn() }))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => ({ respondElicitation: f.respond }) }))
import { ElicitationWidget } from './ElicitationWidget'
import type { ElicitationRequest } from '@kamin/bridge-contracts/types'

// An engine's own permission request reaches the chat as a permission card:
// the tool and what it acts on, answered with Allow, Always (when the engine
// offers it) or Deny, never as a question to type an answer into.

afterEach(() => { render(null, document.body); f.respond.mockReset() })

const request = (always: boolean): ElicitationRequest => ({
  requestId: 'perm', toolName: 'Bash', message: 'echo perm-check',
  permission: { input: { command: 'echo perm-check' }, always },
})
const show = (always: boolean) => act(() => render(<ElicitationWidget tabId="tab" request={request(always)} />, document.body))
const buttons = () => [...document.body.querySelectorAll('button')].map(b => b.textContent)
const press = (label: string) => act(() => [...document.body.querySelectorAll('button')].find(b => b.textContent === label)!.click())

it('reads as a permission for the tool, with no answer field', () => {
  show(true)
  const text = document.body.textContent ?? ''
  expect(text).toContain('Permission Required')
  expect(text).toContain('Bash')
  expect(text).toContain('echo perm-check')
  expect(text).not.toContain('Claude is asking')
  expect(document.body.querySelector('input')).toBeNull()
  expect(buttons()).toEqual(['Allow', 'Always', 'Deny'])
})

it('shows what is asked for on the first line, above everything that folds', () => {
  const asked = request(false)
  asked.permission!.input = { command: 'echo ' + 'x'.repeat(300), description: 'Print' }
  act(() => render(<ElicitationWidget tabId="tab" request={asked} />, document.body))
  const input = document.body.querySelector('pre')!
  expect(input.textContent!.split('\n')[0]).toContain('{ "command": "echo xxx')
  expect(input.nextElementSibling?.textContent).toBe('Show full input')
  act(() => (input.nextElementSibling as HTMLElement).click())
  expect(JSON.parse(input.textContent!)).toEqual(asked.permission!.input)
})

it('says why a hook asks', () => {
  const asked = request(false)
  asked.permission!.reason = 'This deletes the build. Sure?'
  act(() => render(<ElicitationWidget tabId="tab" request={asked} />, document.body))
  expect(document.body.textContent).toContain('This deletes the build. Sure?')
})

it('offers Always only when the engine does', () => {
  show(false)
  expect(buttons()).toEqual(['Allow', 'Deny'])
})

it.each([
  ['Allow', ['perm', 'accept', {}, 'tab']],
  ['Always', ['perm', 'accept', { always: true }, 'tab']],
  ['Deny', ['perm', 'deny', undefined, 'tab']],
])('%s answers the request', (label, args) => {
  show(true)
  press(label)
  expect(f.respond).toHaveBeenCalledExactlyOnceWith(...args)
})
