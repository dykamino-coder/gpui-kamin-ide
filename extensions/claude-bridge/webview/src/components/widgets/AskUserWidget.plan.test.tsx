// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
const f = vi.hoisted(() => ({ respond: vi.fn() }))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => ({ respondAskUser: f.respond }) }))
import { AskUserWidget } from './AskUserWidget'
import { activeWidgets } from '../../signals/widgets'
import { PLAN_APPROVED, PLAN_REJECTED } from '@kamin/bridge-contracts/plan-approval'

// The plan card answers with the values the extension acts on: an approval
// must restore the pre-plan policy, not just type a word to the engine.

afterEach(() => { render(null, document.body); activeWidgets.value = []; f.respond.mockReset() })

it.each([['Approve', PLAN_APPROVED], ['Reject', PLAN_REJECTED]])('the %s button answers with the shared plan answer', (label, expected) => {
  const data = { requestId: 'plan', question: 'Approve this plan?', plan: '# Prepare\n\n1. **Build**', isPlanApproval: true }
  activeWidgets.value = [{ requestId: 'plan', resolved: false, type: 'askUser', data: { tabId: 'tab', data } }]
  act(() => render(<AskUserWidget tabId="tab" data={data} />, document.body))
  expect(document.querySelector('.widget-plan h1')?.textContent).toBe('Prepare')
  expect(document.querySelector('.widget-plan li strong')?.textContent).toBe('Build')
  const button = [...document.body.querySelectorAll('button')].find(b => b.textContent === label)!
  act(() => button.click())
  expect(f.respond).toHaveBeenCalledExactlyOnceWith('plan', expected, 'tab')
  expect(activeWidgets.value[0]!.resolved).toBe(true)
})

it.each(['use a queue', 'Approved', 'Rejected'])('sends plan feedback "%s" without approving the plan', feedback => {
  const data = { requestId: 'plan', question: 'Approve?', plan: 'steps', isPlanApproval: true, options: ['Approved', 'Rejected', 'Edit'] }
  activeWidgets.value = [{ requestId: 'plan', resolved: false, type: 'askUser', data: { tabId: 'tab', data } }]
  act(() => render(<AskUserWidget tabId="tab" data={data} />, document.body))
  const input = document.body.querySelector('textarea')!
  act(() => {
    input.value = feedback
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const buttons = [...document.body.querySelectorAll('button')]
  expect(buttons.some(b => b.textContent === 'Approve' && !b.disabled)).toBe(false)
  const send = buttons.find(b => b.textContent === 'Request changes')!
  act(() => send.click())
  expect(f.respond).toHaveBeenCalledExactlyOnceWith('plan', 'Requested changes: ' + feedback, 'tab')
})
