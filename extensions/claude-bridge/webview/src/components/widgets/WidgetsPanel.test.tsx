// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { activeWidgets, cardTab, beginQuestionSnapshot, endQuestionSnapshot, markAnswered, showQuestion, submitQuestion, reopenQuestion, settleQuestion } from '../../signals/widgets'
import { activeTabId, tabs } from '../../signals/tabs'
import type { TabInfo } from '@kamin/bridge-contracts/types'
import { WidgetsPanel } from './WidgetsPanel'
import { elicitationCard } from '../../signals/question-cards.test-support'

vi.mock('../../hooks/useBridge', () => ({ useBridge: () => ({}) }))
vi.mock('./QueueWidget', () => ({ QueueWidget: () => null }))

afterEach(() => {
  act(() => render(null, document.body))
  activeWidgets.value = []
  activeTabId.value = null
  tabs.value = []
  vi.useRealTimers()
})

function mount() {
  tabs.value = [{ id: 'a', engine: 'claude' }, { id: 'b', engine: 'codex' }] as TabInfo[]
  for (const tabId of ['a', 'b']) {
    showQuestion(tabId, 'askUser', 'same', { tabId, data: { requestId: 'same', question: tabId + '?' } })
  }
  activeTabId.value = 'a'
  act(() => render(<WidgetsPanel />, document.body))
}

it('does not reuse a draft answer across sessions with the same request ID', () => {
  mount()
  const input = document.querySelector('textarea')!
  act(() => {
    input.value = 'private draft'
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => { activeTabId.value = 'b' })
  expect(document.querySelector('textarea')!.value).toBe('')
  expect(document.body.textContent).toContain('b?')
  act(() => {
    showQuestion('a', 'askUser', 'same', { tabId: 'a', data: { requestId: 'same', question: 'a?' } })
    activeTabId.value = 'a'
  })
  expect(document.querySelector('textarea')!.value).toBe('private draft')
  act(() => showQuestion('a', 'askUser', 'same', { tabId: 'a', data: { requestId: 'same', question: 'changed?' } }))
  expect(document.querySelector('textarea')!.value).toBe('')
})

it('retains a schema draft until the receipt and forgets it on ID reuse', () => {
  mount()
  const show = () => showQuestion('a', 'elicitation', 'same', elicitationCard('a', 'same', { requestedSchema: { properties: { label: { type: 'string' } } } }))
  act(show)
  const field = () => document.querySelector<HTMLInputElement>('input[placeholder="label"]')!
  act(() => {
    field().value = 'unsent'
    field().dispatchEvent(new Event('input', { bubbles: true }))
    activeTabId.value = 'b'
  })
  act(() => { activeTabId.value = 'a' })
  expect(field().value).toBe('unsent')
  act(() => {
    settleQuestion('a', 'same', 'elicitation')
    show()
  })
  expect(field().value).toBe('')
})

it('reconciles interrupted replays without dropping focus, draft text or new arrivals', () => {
  mount()
  const field = document.querySelector('textarea')!
  field.focus()
  act(() => {
    field.value = 'unfinished'
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const replay = (tabId: string) => showQuestion(tabId, 'askUser', 'same', {
    tabId, data: { requestId: 'same', question: tabId + '?' },
  })
  act(() => {
    beginQuestionSnapshot()
    replay('b')
    beginQuestionSnapshot()
    replay('a')
    showQuestion('c', 'askUser', 'same', { tabId: 'c', data: { requestId: 'same', question: 'new' } })
    endQuestionSnapshot()
    endQuestionSnapshot()
  })
  expect(activeWidgets.value.map(cardTab)).toEqual(['a', 'c'])
  expect(document.activeElement).toBe(field)
  expect(field.value).toBe('unfinished')
})

it('handles immediate failure, retry and a duplicate click before render', () => {
  mount()
  const send = vi.fn()
  act(() => {
    submitQuestion('a', 'askUser', 'same', () => reopenQuestion('a', 'askUser', 'same'))
    expect(activeWidgets.value[0]!.resolved).toBe(false)
    expect(() => submitQuestion('a', 'askUser', 'same', () => { throw new Error('offline') })).toThrow('offline')
    submitQuestion('a', 'askUser', 'same', send)
    submitQuestion('a', 'askUser', 'same', send)
  })
  expect(send).toHaveBeenCalledOnce()
})

it('names the source engine on both types of question', () => {
  mount()
  act(() => {
    showQuestion('b', 'elicitation', 'second', elicitationCard('b', 'second', { message: 'question' }))
    activeTabId.value = 'b'
  })
  expect(document.body.textContent?.match(/ChatGPT is asking/g)).toHaveLength(2)
})

it('reopens unanswered receipts on their own deadlines despite traffic on other tabs', () => {
  vi.useFakeTimers()
  mount()
  act(() => markAnswered('a', 'askUser', 'same'))
  act(() => { vi.advanceTimersByTime(20_000) })
  act(() => markAnswered('b', 'askUser', 'same'))
  act(() => { vi.advanceTimersByTime(10_000) })
  expect(activeWidgets.value.map(w => w.resolved)).toEqual([false, true])
  act(() => { vi.advanceTimersByTime(20_000) })
  expect(activeWidgets.value.map(w => w.resolved)).toEqual([false, false])
})
