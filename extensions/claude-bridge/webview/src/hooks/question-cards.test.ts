import { afterEach, expect, it, vi } from 'vitest'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'

// Question and permission cards: one card per tab + request id, every pending
// question stays until its recipient settles it, and a closed tab takes its
// own questions with it.

const state = vi.hoisted(() => ({ effects: [] as Array<() => void>, receivers: new Set<(frame: unknown) => void>() }))
vi.mock('preact/hooks', () => ({ useRef: (value: unknown) => ({ current: value }), useEffect: (fn: () => (() => void)) => state.effects.push(fn()) }))
vi.mock('../signals/toasts', () => ({ showToast: vi.fn() }))
vi.mock('@bridge/storage', () => ({ storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() } }))
vi.mock('../lib/webview-api', () => ({
  sendToWorkspaceHost: (api: { postMessage(message: unknown): void }, channel: string, ...args: unknown[]) => api.postMessage({ kind: 'send', channel, args }),
  vscodeApi: {
  postMessage: vi.fn(),
  onHostMessage: (receiver: (frame: unknown) => void) => { state.receivers.add(receiver); return () => state.receivers.delete(receiver) },
} }))
import { useBridgeListeners } from './useBridgeListeners'
import { activeWidgets, cardTab, markAnswered } from '../signals/widgets'
import { choiceDraft } from '../components/widgets/question-draft'
import { draftOwner, draftValue, resetOwnedDraft } from '../lib/draft-owner'
import { tabs } from '../signals/tabs'

afterEach(() => {
  for (const cleanup of state.effects.splice(0)) cleanup()
  activeWidgets.value = []
  tabs.value = []
  state.receivers.clear()
})

function listen() {
  const handlers: Record<string, (...args: any[]) => void> = {}
  const bridge = new Proxy({}, { get: (_, name: string) => {
    if (name.startsWith('on')) return (callback: (...args: any[]) => void) => { handlers[name] = callback; return () => {} }
    return () => Promise.resolve(name === 'listTabs' ? [] : null)
  } }) as KaminBridgeApi
  useBridgeListeners(bridge, { current: new Map() }, { value: false })
  return handlers
}
const cards = () => activeWidgets.value.map(w => [cardTab(w), w.type, w.requestId, w.resolved])

it('a second question keeps the first, and the same id in another tab is another card', () => {
  const on = listen()
  on.onAskUserQuestion('a', { requestId: 'q1', question: 'first?' })
  on.onElicitationRequest('a', { requestId: 'e1', message: 'elicit' })
  on.onAskUserQuestion('a', { requestId: 'q2', question: 'second?' })
  on.onAskUserQuestion('b', { requestId: 'q1', question: 'other tab' })
  on.onAskUserQuestion('a', { requestId: 'q1', question: 'first, resent' })
  expect(cards()).toEqual([
    ['a', 'askUser', 'q1', false], ['a', 'elicitation', 'e1', false], ['a', 'askUser', 'q2', false], ['b', 'askUser', 'q1', false],
  ])
  expect(activeWidgets.value[0]!.data).toMatchObject({ data: { question: 'first, resent' } })
})

it('an answered card stays until its own receipt, of its own tab and kind', () => {
  const on = listen()
  on.onAskUserQuestion('a', { requestId: 'q', question: '?' })
  on.onAskUserQuestion('b', { requestId: 'q', question: '?' })
  on.onPermissionRequest('a', { requestId: 'p', toolName: 'Bash', input: {}, category: 'shell' })
  on.onElicitationRequest('a', { requestId: 'p', message: 'same id, other kind' })
  markAnswered('a', 'askUser', 'q')
  markAnswered('a', 'permission', 'p')
  expect(cards()).toEqual([['a', 'askUser', 'q', true], ['b', 'askUser', 'q', false], ['a', 'permission', 'p', true], ['a', 'elicitation', 'p', false]])
  on.onAskUserResolved('a', { requestId: 'q' })
  on.onPermissionResolved('a', { requestId: 'p' })
  expect(cards()).toEqual([['b', 'askUser', 'q', false], ['a', 'elicitation', 'p', false]])
  on.onElicitationResolved('a', { requestId: 'p' })
  expect(cards()).toEqual([['b', 'askUser', 'q', false]])
})

it('a page that was hidden drops what the host has no more, and gives the typed words back', () => {
  const on = listen()
  on.onAskUserQuestion('a', { requestId: 'q', question: '?' })
  on.onAskUserQuestion('b', { requestId: 'q', question: '?' })
  on.onPermissionRequest('a', { requestId: 'p', toolName: 'Bash', input: {}, category: 'shell' })
  markAnswered('b', 'askUser', 'q')
  choiceDraft(activeWidgets.value[0]!.data, 1).answers.value = [{ selected: null, picked: [], text: 'my own words' }]
  const [, kept] = activeWidgets.value
  on.onQuestionsStanding([['ask-user-question', 'b', 'q']])
  expect(cards()).toEqual([['b', 'askUser', 'q', true]])
  expect(activeWidgets.value[0]).toBe(kept)
  expect(draftValue(draftOwner('a')).text).toBe('my own words')
})

it('an answer that did not reach its chat opens that card again, with the reason shown', async () => {
  const { showToast } = await import('../signals/toasts')
  const on = listen()
  on.onAskUserQuestion('a', { requestId: 'q', question: '?' })
  on.onAskUserQuestion('b', { requestId: 'q', question: '?' })
  on.onElicitationRequest('a', { requestId: 'q', message: 'same id, other kind' })
  markAnswered('a', 'askUser', 'q')
  markAnswered('b', 'askUser', 'q')
  markAnswered('a', 'elicitation', 'q')
  on.onQuestionUndelivered('a', { requestId: 'q', kind: 'askUser', reason: 'The chat is reconnecting.' })
  expect(cards()).toEqual([['a', 'askUser', 'q', false], ['b', 'askUser', 'q', true], ['a', 'elicitation', 'q', true]])
  expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('The chat is reconnecting.') }))
})

it('the workspace host settles only the named tab and kind', () => {
  const on = listen()
  on.onAskUserQuestion('a', { requestId: 'q', question: '?' })
  on.onAskUserQuestion('b', { requestId: 'q', question: '?' })
  for (const receiver of state.receivers) receiver({ kind: 'event', channel: 'workspace:question-resolved', args: ['q', 'b', 'ask-user-question'] })
  expect(cards()).toEqual([['a', 'askUser', 'q', false]])
})

it.each(['claude', 'codex', 'antigravity'])('%s retains closed cards without reopening them on late delivery errors or replay', (tabId) => {
  const on = listen()
  on.onElicitationRequest(tabId, { requestId: 'q', message: 'Question' })
  on.onPermissionRequest(tabId, { requestId: 'p', toolName: 'Bash', input: {}, category: 'shell' })
  markAnswered(tabId, 'elicitation', 'q')
  on.onElicitationResolved(tabId, { requestId: 'q', closed: 'connection-lost' })
  on.onPermissionResolved(tabId, { requestId: 'p', closed: 'connection-lost' })
  expect(activeWidgets.value.map(w => [w.type, w.resolved, w.closed, w.receiptDue])).toEqual([
    ['elicitation', true, 'connection-lost', undefined], ['permission', true, 'connection-lost', undefined],
  ])
  on.onQuestionUndelivered(tabId, { requestId: 'q', kind: 'elicitation', reason: 'late failure' })
  on.onElicitationRequest(tabId, { requestId: 'q', message: 'Question' })
  for (const receiver of state.receivers) {
    receiver({ kind: 'event', channel: 'workspace:snapshot-start', args: [] })
    receiver({ kind: 'event', channel: 'workspace:snapshot-end', args: [] })
  }
  expect(cards()).toEqual([[tabId, 'elicitation', 'q', true], [tabId, 'permission', 'p', true]])
})

it('a reconnect and re-offer without a resolution keeps the question live', () => {
  const on = listen()
  const request = { requestId: 'q', message: 'Question' }
  on.onElicitationRequest('a', request)
  on.onElicitationRequest('a', request)
  expect(cards()).toEqual([['a', 'elicitation', 'q', false]])
  on.onElicitationResolved('a', { requestId: 'q' })
  expect(cards()).toEqual([])
})

const send = (channel: string, ...args: unknown[]) => {
  for (const receiver of state.receivers) receiver({ kind: 'event', channel, args })
}

it.each([
  ['the workspace host settles it before its own receipt', (on: ReturnType<typeof listen>) => {
    send('workspace:question-resolved', 'q', 'a', 'ask-user-question')
    on.onAskUserResolved('a', { requestId: 'q' })
  }],
  ['its own receipt settles it', (on: ReturnType<typeof listen>) => on.onAskUserResolved('a', { requestId: 'q' })],
  ['the host no longer has it after a reconnect', () => {
    send('workspace:snapshot-start')
    send('workspace:snapshot-end')
  }],
])('words typed into a card go to the chat once when %s', (_, settle) => {
  resetOwnedDraft('a')
  const on = listen()
  on.onAskUserQuestion('a', { requestId: 'q', question: '?' })
  choiceDraft(activeWidgets.value[0]!.data, 1).answers.value = [{ selected: null, picked: [], text: 'half an answer' }]
  settle(on)
  expect(cards()).toEqual([])
  expect(draftValue(draftOwner('a')).text).toBe('half an answer')
})

it('an answer that was sent does not come back to the chat', () => {
  resetOwnedDraft('a')
  const on = listen()
  on.onAskUserQuestion('a', { requestId: 'q', question: '?' })
  choiceDraft(activeWidgets.value[0]!.data, 1).answers.value = [{ selected: null, picked: [], text: 'the answer' }]
  markAnswered('a', 'askUser', 'q')
  send('workspace:question-resolved', 'q', 'a', 'ask-user-question')
  on.onAskUserResolved('a', { requestId: 'q' })
  expect(cards()).toEqual([])
  expect(draftValue(draftOwner('a')).text).toBe('')
})
