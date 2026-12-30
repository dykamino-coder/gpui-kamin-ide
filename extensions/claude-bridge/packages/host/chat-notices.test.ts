import { beforeEach, expect, it, vi } from 'vitest'
const toasts = vi.hoisted(() => ({ spawnToast: vi.fn(), closeToastsMatching: vi.fn() }))
vi.mock('./main/notifications/toast-window', () => toasts)

import { QuestionLedger } from '@kamin/bridge-client/transcript'
import { chatNotices } from './chat-notices'
import type { TabManager } from './main/tab-manager'

type Notice = { kind: string; tabId: string; requestId?: string; title: string; message: string }
let shown: Notice[] = []
let announced = 0

beforeEach(() => {
  shown = []
  announced = 0
  toasts.spawnToast.mockImplementation((notice: Notice) => { shown.push(notice); announced++ })
  toasts.closeToastsMatching.mockImplementation((match: (notice: Notice) => boolean) => { shown = shown.filter(notice => !match(notice)) })
})

/** Chats `open` (in front) and `other` of one host, with its own ledger of cards. */
function chats() {
  const state = { active: 'open', visible: true, beside: '' }
  const marks = new Map<string, boolean>()
  const tabs = { hooks: { onAsking: vi.fn() } as unknown as TabManager['hooks'], getActiveTabId: () => state.active,
    getTab: (id: string) => ({ sessionTitle: `Chat ${id}`, label: id }),
    acts: { isBeside: (id: string) => id === state.beside, markAsking: (id: string, asks: boolean) => { marks.set(id, asks) } } }
  const ledger = new QuestionLedger()
  const notices = chatNotices(tabs as never, () => state.visible, () => ledger.open())
  ledger.onChange = notices.update
  const plan = (tabId: string) => ledger.observe('elicitation-request', [tabId, { requestId: `plan-${tabId}`, toolName: 'ExitPlanMode', message: '# Plan' }])
  const go = (change: Partial<typeof state>) => { Object.assign(state, change); notices.update() }
  return { go, plan, ledger, notices, hooks: tabs.hooks, marked: () => [...marks].filter(([, asks]) => asks).map(([id]) => id) }
}

/** Every kind of card, how it comes, how an answer and its withdrawal arrive, and what its notice says. */
const KINDS = [
  ['a permission', 'permission-request', { toolName: 'Bash' }, 'permission-response', 'permission-resolved', 'A chat is waiting for your permission', 'Tab «Chat other»'],
  ['a form of the engine', 'elicitation-request', { toolName: 'Fixture', message: 'Which harbour?' }, 'elicitation-response', 'elicitation-resolved', 'A chat is waiting for your answer', 'Which harbour?'],
  ['a question', 'ask-user-question', { question: 'Color\n\nWhich one?', questions: [{ question: 'Which one?' }] }, 'ask-user-response', 'ask-user-resolved', 'A chat is waiting for your answer', 'Which one?'],
  ['a plan', 'ask-user-question', { question: 'Approve this plan?', plan: '# Plan', isPlanApproval: true }, 'ask-user-response', 'ask-user-resolved', 'A plan is waiting for your decision', 'Tab «Chat other»'],
] as const
const answerOf = (channel: string, tabId: string) => channel === 'elicitation-response' ? ['q', 'accept', {}, tabId] : ['q', 'yes', tabId]

it.each(KINDS)('%s of a chat nobody sees gives one notice and a mark, both gone with the answer or its end', (_what, ask, card, answer, end, title, message) => {
  const { ledger, marked, hooks } = chats()
  ledger.observe(ask, ['other', { requestId: 'q', ...card }])
  // A reconnected chat sends its card again.
  ledger.observe(ask, ['other', { requestId: 'q', ...card }])
  expect(shown).toEqual([expect.objectContaining({ kind: 'question', tabId: 'other', requestId: 'q', title, message })])
  expect(announced).toBe(1)
  expect(marked()).toEqual(['other'])
  expect(ledger.answer(answer, answerOf(answer, 'other'))).toBe(true)
  expect([shown, marked()]).toEqual([[], []])
  ledger.observe(end, ['other', { requestId: 'q' }])

  ledger.observe(ask, ['other', { requestId: 'q2', ...card }])
  ledger.observe(end, ['other', { requestId: 'q2' }])
  expect([shown, marked(), announced]).toEqual([[], [], 2])
  expect(hooks.onAsking).toHaveBeenCalledTimes(4)
})

it.each(KINDS)('%s of the chat on screen keeps its mark without a toast', (_what, ask, card) => {
  const { ledger, marked, go } = chats()
  ledger.observe(ask, ['open', { requestId: 'q', ...card }])
  expect([shown, marked()]).toEqual([[], ['open']])
  // They saw it and went elsewhere: the tab says that it waits, no notice comes late.
  go({ active: 'other' })
  expect([shown, marked()]).toEqual([[], ['open']])
})

it('a form of a connector is of the chat that called it: a notice and a mark there, both gone with its end', () => {
  const { ledger, marked, go } = chats()
  const form = (requestId: string, tabId: string) =>
    ledger.observe('mcp-elicitation-request', [{ requestId, tabId, serverName: 'zel', message: 'Which berth?' }])
  form('q', 'other')
  expect(shown).toEqual([expect.objectContaining({ tabId: 'other', requestId: 'q', title: 'A connector is waiting for your answer', message: 'zel: Which berth?' })])
  expect(marked()).toEqual(['other'])
  // The person goes there, sees the form, comes back without an answer.
  go({ active: 'other' })
  expect([shown, marked()]).toEqual([[], ['other']])
  go({ active: 'open' })
  expect([shown, marked()]).toEqual([[], ['other']])
  expect(ledger.answer('mcp-elicitation-response:q', [])).toBe(true)
  expect(marked()).toEqual([])
  ledger.observe('mcp-elicitation-resolved', ['q'])
  form('q2', 'other')
  ledger.observe('mcp-elicitation-resolved', ['q2'])
  form('q3', 'open')
  expect([shown, marked(), announced, ledger.open().length]).toEqual([[], ['open'], 2, 1])
})

it("the Bridge server's card of a connector says that a connector waits, as the client's own form does", () => {
  const { ledger } = chats()
  ledger.observe('elicitation-request', ['other', { requestId: 'q', toolName: 'elicitation', message: 'zel: Which berth?', connector: { name: 'zel', message: 'Which berth?' } }])
  expect(shown).toEqual([expect.objectContaining({ tabId: 'other', title: 'A connector is waiting for your answer', message: 'zel: Which berth?' })])
})

it('a form of a connector that no known chat called needs a notice only while no chat page is visible', () => {
  const { ledger, marked, go } = chats()
  const form = (requestId: string) => ledger.observe('mcp-elicitation-request', [{ requestId, serverName: 'weather', message: 'Which city?' }])
  form('seen')
  expect([shown, marked()]).toEqual([[], ['open']])
  ledger.observe('mcp-elicitation-resolved', ['seen'])
  go({ visible: false })
  form('q')
  expect(shown).toEqual([expect.objectContaining({ title: 'A connector is waiting for your answer', message: 'weather: Which city?' })])
  expect(marked()).toEqual(['open'])
  go({ active: 'other' })
  expect(marked()).toEqual(['other'])
  ledger.observe('mcp-elicitation-resolved', ['q'])
  expect([shown, marked(), announced]).toEqual([[], [], 1])
})

it('a chat on the screen gets no notice of its own question or of its end', () => {
  // Whether its history is drawn yet does not matter: its card is there.
  const { plan, hooks } = chats()
  plan('open')
  hooks.onSessionIdle!('open', '')
  expect(shown).toEqual([])
})

it('a chat the person does not see tells of its plan in words, without a tool name', () => {
  const { plan, go } = chats()
  plan('other')
  expect(shown).toEqual([expect.objectContaining({ kind: 'question', tabId: 'other',
    title: 'A plan is waiting for your decision', message: 'Tab «Chat other»' })])
  // The same chat behind another panel is not seen either.
  go({ visible: false })
  plan('open')
  expect(shown.map(({ tabId }) => tabId)).toEqual(['other', 'open'])
  expect(JSON.stringify(shown.map(({ title, message }) => [title, message]))).not.toContain('ExitPlanMode')
})

it('a notice goes once its chat is shown', () => {
  const { plan, go, marked } = chats()
  plan('other')
  expect(shown).toHaveLength(1)
  go({ active: 'other' })
  expect([shown, marked()]).toEqual([[], ['other']])
  go({ visible: false })
  plan('open')
  expect(shown).toHaveLength(1)
  go({ active: 'open', visible: true })
  expect(shown).toEqual([])
  // A chat with a page of its own is seen beside the active one.
  plan('third')
  expect(shown).toHaveLength(1)
  go({ beside: 'third', visible: false })
  expect(marked()).toContain('third')
  expect(shown).toEqual([])
})

it('an answer its chat did not take asks again', () => {
  const { ledger } = chats()
  ledger.observe('ask-user-question', ['other', { requestId: 'q', question: 'Which one?' }])
  ledger.answer('ask-user-response', ['q', 'Blue', 'other'])
  expect(shown).toEqual([])
  ledger.observe('question-undelivered', ['other', { requestId: 'q', kind: 'askUser', reason: 'busy' }])
  expect(shown).toHaveLength(1)
  // The tab closed: nothing of it waits.
  ledger.observe('tab:closed', ['other'])
  expect(shown).toEqual([])
})

it('waits for both the lifecycle and the open card without issuing extra notices', () => {
  const { plan, ledger, notices, marked } = chats()
  const wait = (waiting: boolean) => notices.observe('session:activity', ['open', { hookDriven: true, waiting }])
  wait(true)
  expect(marked()).toEqual(['open'])
  plan('open')
  wait(false)
  expect(marked()).toEqual(['open'])
  ledger.observe('elicitation-resolved', ['open', { requestId: 'plan-open' }])
  expect(marked()).toEqual([])
  wait(true)
  notices.observe('tab:closed', ['open'])
  expect([shown, marked()]).toEqual([[], []])
})
