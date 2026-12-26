// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'

const f = vi.hoisted(() => ({ bridge: {} as Record<string, unknown> }))
vi.mock('./useBridge', () => ({ useBridge: () => f.bridge }))
vi.mock('../components/widgets/QueueWidget', () => ({ QueueWidget: () => null }))
import { WidgetsPanel } from '../components/widgets/WidgetsPanel'
import { tabPromptReady } from '../signals/connection'
import { activeTabId, tabs } from '../signals/tabs'
import { activeWidgets, showQuestion } from '../signals/widgets'
import { draftOwner, draftValue, resetOwnedDraft } from '../lib/draft-owner'
import { useGlobalEscapeCancel } from './useGlobalEscapeCancel'
import { listenToQuestions } from './bridge-listeners/questions'
import type { ListenerPage } from './bridge-listeners/page'

const order: string[] = []
const settled: Record<string, (tabId: string, data: { requestId: string }) => void> = {}
let stopListening: () => void

function Page() {
  useGlobalEscapeCancel(f.bridge as unknown as KaminBridgeApi)
  return <><WidgetsPanel /><textarea id="prompt-input" /></>
}

beforeEach(() => {
  vi.useFakeTimers()
  order.length = 0
  const on = (kind: string) => (listener: (tabId: string, data: { requestId: string }) => void) => { settled[kind] = listener; return () => {} }
  Object.assign(f.bridge, {
    escapeSession: vi.fn(() => { order.push('stop') }), sendInput: vi.fn(),
    respondAskUser: vi.fn((_id: string, answer: string) => { order.push(`answer:${answer}`) }),
    respondElicitation: vi.fn((_id: string, action: string) => { order.push(action) }),
    onElicitationRequest: on('elicitation-request'), onElicitationResolved: on('elicitation'), onPermissionRequest: on('permission-request'),
    onPermissionResolved: on('permission'), onAskUserQuestion: on('ask-request'), onAskUserResolved: on('askUser'),
  })
  stopListening = listenToQuestions({ bridge: f.bridge } as unknown as ListenerPage)
  tabs.value = [{ id: 'a', status: 'connected' }] as typeof tabs.value
  activeTabId.value = 'a'
  working(true)
  resetOwnedDraft('a')
})
afterEach(() => {
  stopListening()
  act(() => render(null, document.body))
  activeWidgets.value = []; tabs.value = []; activeTabId.value = null; tabPromptReady.value = new Map()
  vi.clearAllTimers(); vi.useRealTimers()
})

function working(on: boolean): void { tabPromptReady.value = new Map([['a', !on]]) }
const cards = {
  askUser: () => showQuestion('a', 'askUser', 'q', { tabId: 'a', data: { requestId: 'q', question: 'Which one?' } }),
  plan: () => showQuestion('a', 'askUser', 'q', { tabId: 'a', data: { requestId: 'q', question: 'Approve?', plan: 'Steps', isPlanApproval: true } }),
  elicitation: () => showQuestion('a', 'elicitation', 'q', { tabId: 'a', request: { requestId: 'q', toolName: 'AskUserQuestion', message: 'Which one?' } }),
}
function open(card: keyof typeof cards): HTMLInputElement {
  act(() => { cards[card](); render(<Page />, document.body) })
  return document.querySelector<HTMLInputElement>('textarea:not(#prompt-input), input')!
}
function type(field: HTMLInputElement, text: string): void {
  act(() => { field.value = text; field.dispatchEvent(new Event('input', { bubbles: true })) })
}
function escape(): void {
  act(() => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    document.activeElement!.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', bubbles: true }))
  })
}
const draft = () => draftValue(draftOwner('a')).text

it.each([['askUser', 'answer:'], ['plan', 'answer:'], ['elicitation', 'dismiss']] as const)(
  'Escape in the field of a card (%s) stops the turn and leaves the question', (card, left) => {
    const field = open(card)
    expect(document.activeElement).toBe(field)
    escape()
    expect(order).toEqual(['stop', left])
    expect(draft()).toBe('')
    expect(document.activeElement!.id).toBe('prompt-input')
  })

it.each(['askUser', 'plan', 'elicitation'] as const)('what was typed into the card (%s) goes to the input, once', card => {
  type(open(card), 'the second one')
  escape()
  expect(draft()).toBe('the second one')
  act(() => settled[card === 'elicitation' ? 'elicitation' : 'askUser']!('a', { requestId: 'q' }))
  expect(activeWidgets.value).toEqual([])
  expect(draft()).toBe('the second one')
})

it('a card that waits without a turn is left, and nothing is stopped', () => {
  const field = open('askUser')
  working(false)
  expect(document.activeElement).toBe(field)
  escape()
  expect(order).toEqual(['answer:'])
})

it('a card that goes with a turn stopped elsewhere gives its text back too', () => {
  type(open('askUser'), 'half an answer')
  act(() => settled.askUser!('a', { requestId: 'q' }))
  expect(draft()).toBe('half an answer')
})

it("a connector's form keeps its values to itself", () => {
  act(() => {
    showQuestion('a', 'elicitation', 'q', { tabId: 'a', request: { requestId: 'q', toolName: 'elicitation', message: 'Key?', connector: { name: 'zel', message: 'Key?' }, requestedSchema: { type: 'object', properties: { key: { type: 'string' } } } } })
    render(<Page />, document.body)
  })
  type(document.querySelector('input')!, 'value for the connector')
  act(() => settled.elicitation!('a', { requestId: 'q' }))
  expect(draft()).toBe('')
})
