import { expect, it, vi } from 'vitest'
import { LeftQuestions, type LeftQuestion } from '../session/left-questions'
import { QuestionLedger } from '../session/question-ledger'

const event = (channel: string, tab: string, card: object) => ({ kind: 'event' as const, channel, args: [tab, card] })
const ask = (requestId: string) => event('ask-user-question', 'tab', { requestId, question: '?' })
const plan = event('elicitation-request', 'tab', { requestId: 'plan', toolName: 'ExitPlanMode', message: '# Plan' })

function kept(saved?: unknown) {
  const save = vi.fn<(chats: Record<string, LeftQuestion[]>) => void>()
  return { left: new LeftQuestions({ load: () => saved, save }), save, filed: () => JSON.parse(JSON.stringify(save.mock.lastCall![0])) }
}
const ids = (left: LeftQuestions, chat = 'chat') => left.of(chat).map(({ card }) => card.requestId)

it('keeps the questions and the plan of a chat, and nothing that ends with its call', () => {
  const { left, filed } = kept()
  left.leave('chat', [ask('q'), plan,
    event('permission-request', 'tab', { requestId: 'p', toolName: 'Bash' }),
    event('elicitation-request', 'tab', { requestId: 'form', toolName: 'server', message: '?' })])
  expect(ids(left)).toEqual(['q', 'plan'])
  // Another host starts with what this one filed.
  expect(ids(kept(filed()).left)).toEqual(['q', 'plan'])
})

it('drops an answered question everywhere, and a deleted chat with all of them', () => {
  const { left, filed } = kept()
  left.leave('chat', [ask('q'), plan])
  left.observe('ask-user-question', ['next', { requestId: 'q' }])
  left.observe('ask-user-resolved', ['next', { requestId: 'q' }])
  expect(ids(left)).toEqual(['plan'])
  expect(Object.keys(filed())).toEqual(['chat'])
  left.forget('chat')
  expect(ids(left)).toEqual([])
  expect(filed()).toEqual({})
})

it('a chat whose tab closed with nothing open asks nothing', () => {
  const { left } = kept()
  left.leave('chat', [ask('q')])
  left.leave('chat', [])
  expect(ids(left)).toEqual([])
})

it('reads past what an older or damaged file holds', () => {
  const question = { channel: 'ask-user-question', card: { requestId: 'q' } }
  expect(ids(kept({ chat: [null, { channel: 'other' }, question], broken: 7 }).left)).toEqual(['q'])
  expect(ids(kept('text').left)).toEqual([])
})

it('keeps the chats left last', () => {
  const { left } = kept()
  for (let i = 0; i <= 200; i++) left.leave(`chat-${i}`, [ask(`q-${i}`)])
  expect(ids(left, 'chat-0')).toEqual([])
  expect(ids(left, 'chat-200')).toEqual(['q-200'])
})

it('the ledger names the cards of one tab that left no receipt, an undelivered answer among them', () => {
  const ledger = new QuestionLedger()
  for (const { channel, args } of [ask('q'), plan, event('ask-user-question', 'other', { requestId: 'o' })]) ledger.observe(channel, args)
  ledger.answer('ask-user-response', ['q', 'Blue', 'tab'])
  const unsettled = () => ledger.unsettled('tab').map(({ args }) => (args[1] as { requestId: string }).requestId)
  expect(unsettled()).toEqual(['q', 'plan'])
  ledger.observe('ask-user-resolved', ['tab', { requestId: 'q' }])
  expect(unsettled()).toEqual(['plan'])
})
