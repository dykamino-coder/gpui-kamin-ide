// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { canSuspend } from './can-suspend'
import { draftOperations, draftOwner, startDraftOperation } from './draft-owner'
import { composing, noteEarly } from './early-draft'
import { keepInput } from './kept-answers'
import { formDraft } from '../components/widgets/question-draft'
import { activeWidgets, markAnswered, settleQuestion, showQuestion } from '../signals/widgets'
import { noteSend, sendAnswered } from './unanswered-sends'
import { onUndelivered } from './undelivered'
import { submissions } from '../signals/submissions'

vi.mock('../signals/scroll-memory', () => ({ save: () => true }))

afterEach(() => {
  for (const operation of draftOperations.peek()) operation.discard()
  activeWidgets.value = []
  submissions.value = new Map()
  localStorage.clear()
})

it.each(['file', 'file-picker', 'microphone', 'recording', 'transcribing'] as const)(
  'keeps a pending %s even before a tab binds, releases on discard', type => {
    const op = startDraftOperation(draftOwner('other'), type, () => new Promise(() => {}), type)
    expect(canSuspend()).toBe(false)
    op.discard()
    expect(canSuspend()).toBe(true)
  },
)

it('retains a failed attachment until its Retry succeeds', async () => {
  let attempts = 0
  const op = startDraftOperation(draftOwner('file'), 'file', async () => {
    if (++attempts === 1) throw new Error('offline')
    return { attachments: [{ path: 'a.txt', name: 'a.txt', ext: 'txt' }] }
  })
  await op.done
  expect(op.status).toBe('failed')
  expect(canSuspend()).toBe(false)
  op.retry()
  expect(canSuspend()).toBe(false)
  await op.done
  expect(draftOperations.peek()).toHaveLength(0)
  expect(canSuspend()).toBe(true)
})

it('keeps composing and early input until both have finished', () => {
  composing('x', true)
  noteEarly('y', 'text')
  expect(canSuspend()).toBe(false)
  noteEarly('y', '')
  expect(canSuspend()).toBe(false)
  composing('x', false)
  expect(canSuspend()).toBe(true)
})

it('keeps a private answer without persisting it or retaining a replaced card', () => {
  const card = { requestId: 'prompt' }
  showQuestion('', 'mcpElicitation', 'prompt', card)
  expect(canSuspend()).toBe(true)
  keepInput(card, { response: 'words' }, 'words')
  expect(localStorage.length).toBe(0)
  expect(canSuspend()).toBe(false)
  keepInput(card, undefined, '')
  expect(canSuspend()).toBe(true)
  keepInput(card, { response: 'words' }, 'words')
  activeWidgets.value = []
  expect(canSuspend()).toBe(true)
})

it('releases a connector form only when the question can no longer reopen', () => {
  const request = { requestId: 'q', toolName: 'elicitation', message: 'Value', connector: { name: 'Demo', message: 'Value' } }
  const card = { tabId: 'chat', request }
  showQuestion('chat', 'elicitation', 'q', card)
  formDraft(card).simpleResponse.value = 'answer'
  expect(canSuspend()).toBe(false)
  markAnswered('chat', 'elicitation', 'q')
  expect(canSuspend()).toBe(false)
  settleQuestion('chat', 'q', 'elicitation', { requestId: 'q', closed: 'connection-lost' })
  expect(activeWidgets.peek()[0]?.closed).toBe('connection-lost')
  expect(canSuspend()).toBe(true)
})

it('keeps unanswered sends and a local Retry until their receipt changes', () => {
  noteSend('chat', 'id', 'text', { text: 'text', attachments: [] })
  expect(canSuspend()).toBe(false)
  sendAnswered('id')
  expect(canSuspend()).toBe(true)
  onUndelivered('pty-submit-text', ['chat', 'text', 'lost'])
  expect(canSuspend()).toBe(false)
  submissions.value = new Map()
  expect(canSuspend()).toBe(true)
})
