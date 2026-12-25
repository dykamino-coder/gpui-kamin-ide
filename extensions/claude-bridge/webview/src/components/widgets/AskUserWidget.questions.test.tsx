// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => ({ respondAskUser: vi.fn() }) }))
import { AskUserWidget } from './AskUserWidget'

afterEach(() => { render(null, document.body) })

it('shows several questions as the tabs of every other page and checks an answered one', () => {
  const data = { requestId: 'several', question: '', questions: [
    { header: 'Storage', question: 'Where?', options: ['File', 'Database'] },
    { question: 'Which format?' },
  ] }
  act(() => render(<AskUserWidget tabId="tab" data={data} />, document.body))
  const tabs = () => [...document.body.querySelectorAll<HTMLButtonElement>('[role=group][aria-label=Questions] button')]
  const state = () => tabs().map(tab => [tab.textContent, tab.getAttribute('aria-pressed'), !!tab.querySelector('.fa-check')])
  expect(state()).toEqual([['Storage', 'true', false], ['Q2', 'false', false]])
  act(() => tabs()[1]!.click())
  expect(document.body.textContent).toContain('Which format?')
  const input = document.body.querySelector('textarea')!
  act(() => { input.value = 'Text'; input.dispatchEvent(new Event('input', { bubbles: true })) })
  expect(state()).toEqual([['Storage', 'false', false], ['Q2', 'true', true]])
})
