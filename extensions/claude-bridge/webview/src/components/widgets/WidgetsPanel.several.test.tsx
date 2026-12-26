// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
const respondPermission = vi.hoisted(() => vi.fn())
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => ({ respondPermission }) }))
vi.mock('./QueueWidget', () => ({ QueueWidget: () => null }))
import { WidgetsPanel } from './WidgetsPanel'
import { activeWidgets, settleQuestion, showQuestion } from '../../signals/widgets'
import { activeTabId } from '../../signals/tabs'

afterEach(() => {
  render(null, document.body)
  activeWidgets.value = []
  activeTabId.value = null
})

const cards = () => [...document.querySelectorAll<HTMLElement>('[role=group]')]
const allow = (card: HTMLElement) => card.querySelector<HTMLButtonElement>('button.accept')!
const ask = (requestId: string, toolName: string, input: Record<string, unknown>) =>
  showQuestion('tab', 'permission', requestId, { tabId: 'tab', request: { requestId, toolName, input, category: 'shell' } })

it('shows which call each open permission card belongs to, and Allow answers only its own', () => {
  activeTabId.value = 'tab'
  ask('first', 'Bash', { command: 'make release' })
  act(() => render(<WidgetsPanel />, document.body))
  const first = cards()[0]!
  act(() => ask('second', 'BashOutput', { bash_id: 'k1' }))

  // A later card goes below: the first keeps its place, its element and its call.
  expect(cards()).toHaveLength(2)
  expect(cards()[0]).toBe(first)
  expect(first.textContent).toContain('make release')
  expect(cards()[1]!.textContent).toContain('BashOutput')
  expect(cards()[1]!.textContent).toContain('k1')

  act(() => allow(first).click())
  expect(respondPermission.mock.calls).toEqual([['first', 'allow_once', 'tab']])
  expect(allow(first).disabled).toBe(true)
  expect(allow(cards()[1]!).disabled).toBe(false)
  act(() => settleQuestion('tab', 'first', 'permission'))
  expect(cards().map((card) => card.dataset.requestId)).toEqual(['second'])
})