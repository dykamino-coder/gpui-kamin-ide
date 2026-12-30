// @vitest-environment jsdom
// Keep the keyboard in the right chat across local decisions and new requests.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { activeTabId } from '../../signals/tabs'
import { activeWidgets, showQuestion } from '../../signals/widgets'
import { askCard, elicitationCard, permissionCard } from '../../signals/question-cards.test-support'
import { WidgetsPanel } from './WidgetsPanel'
import { returnToMessage } from '../../lib/chat-focus'

const send = vi.hoisted(() => vi.fn())
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => ({ respondPermission: send, respondElicitation: send }) }))
vi.mock('./QueueWidget', () => ({ QueueWidget: () => null }))

function mount() {
  activeTabId.value = 'a'
  act(() => render(<><textarea id="prompt-input" /><WidgetsPanel /></>, document.body))
  return document.querySelector<HTMLTextAreaElement>('#prompt-input')!
}

afterEach(() => {
  act(() => render(null, document.body))
  activeWidgets.value = []
  activeTabId.value = null
  send.mockReset()
})

for (const kind of ['permission', 'elicitation'] as const) {
  it.each(['Allow', 'Always', 'Deny'])(kind + ' %s returns to the message even with a follow-up question', label => {
    const prompt = mount()
    const card = kind === 'permission' ? permissionCard('a', 'p')
      : elicitationCard('a', 'p', { permission: { input: {}, always: true } })
    act(() => showQuestion('a', kind, 'p', card))
    const button = [...document.querySelectorAll('button')].find(b => b.textContent === label)!
    button.focus()
    send.mockImplementationOnce(() => showQuestion('a', 'askUser', 'q', askCard('a', 'q')))
    act(() => button.click())
    expect(send).toHaveBeenCalledOnce()
    expect(document.querySelectorAll('textarea')).toHaveLength(2)
    expect(document.activeElement).toBe(prompt)
  })
}

it('a question and a schema field cannot split a draft or move its selection', () => {
  const prompt = mount()
  prompt.value = 'half way'
  prompt.focus()
  prompt.setSelectionRange(2, 5)
  act(() => showQuestion('a', 'askUser', 'q', askCard('a', 'q')))
  expect(document.activeElement).toBe(prompt)
  expect([prompt.selectionStart, prompt.selectionEnd]).toEqual([2, 5])
  const other = document.querySelector<HTMLTextAreaElement>('textarea:not(#prompt-input)')!
  other.focus()
  act(() => showQuestion('a', 'elicitation', 'e', elicitationCard('a', 'e')))
  expect(document.activeElement).toBe(other)
  returnToMessage('b')
  expect(document.activeElement).toBe(other)
})
