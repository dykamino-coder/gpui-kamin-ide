import { getEventListeners } from 'node:events'
import { beforeEach, expect, it, vi } from 'vitest'

// AskUserQuestion answers: the answer is the result of that very tool call,
// keyed by its card's request id — delivered only to the tab that asked, each
// answer leaves a receipt for the card, nothing is ever typed into the chat,
// and a late, repeated or stopped answer never becomes a message of its own.

const ipc = vi.hoisted(() => ({ handlers: new Map<string, (...args: any[]) => void>() }))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: {
  on: (channel: string, fn: (...args: any[]) => void) => ipc.handlers.set(channel, fn),
  off: (channel: string, fn: (...args: any[]) => void) => {
    if (ipc.handlers.get(channel) === fn) ipc.handlers.delete(channel)
  },
} }))
import { cancelTabQuestions } from './question-cards'
import { askUserQuestion, disposeUiTools, enterPlanMode, exitPlanMode, reopenQuestion, setupUiTools } from './ui-tools'
import { PLAN_APPROVED, PLAN_REJECTED } from '@kamin/bridge-contracts/plan-approval'
import type { McpResult } from '../tool-result'

const sent: Array<[string, ...unknown[]]> = []
const win = () => ({ isDestroyed: () => false, webContents: { send: (...args: [string, ...unknown[]]) => sent.push(args) } })
beforeEach(() => {
  sent.length = 0
  setupUiTools(win() as any, () => null)
})
const cards = () => sent.filter(([channel]) => channel === 'ask-user-question')
const lastId = () => (cards().at(-1)![2] as { requestId: string }).requestId
/** Starts a question; the call stays pending until its card is answered. */
function ask(tabId: string, question: string, signal?: AbortSignal): { id: string; result: Promise<McpResult>; settled: () => boolean } {
  let done = false
  const result = askUserQuestion({ question }, { tabId, signal }).finally(() => { done = true })
  return { id: lastId(), result, settled: () => done }
}
const answer = (...args: unknown[]) => ipc.handlers.get('ask-user-response')!({}, ...args)
const receipts = () => sent.filter(([channel]) => channel === 'ask-user-resolved').map(([, tab, data]) => [tab, (data as any).requestId])
const text = (result: McpResult) => (result.content[0] as { text: string }).text
const flush = () => new Promise(resolve => setTimeout(resolve, 0))

it('the answer is the result of the call that asked, not a placeholder that returns before the user answered', async () => {
  const q = ask('a', 'color?')
  await flush()
  expect(q.settled()).toBe(false)
  answer(q.id, 'Blue', 'a')
  const result = await q.result
  expect(result.isError).toBeFalsy()
  expect(text(result)).toContain('Blue')
  expect(receipts()).toEqual([['a', q.id]])
})

it('answers reach only the asking call, each with one receipt, and a second question keeps the first', async () => {
  const first = ask('a', 'first?')
  const second = ask('a', 'second?')
  answer(second.id, 'two', 'b')
  await flush()
  expect(second.settled()).toBe(false)
  expect(receipts()).toEqual([])
  answer(second.id, 'two', 'a')
  expect(text(await second.result)).toContain('two')
  expect(first.settled()).toBe(false)
  answer(first.id, 'one')
  expect(text(await first.result)).toContain('one')
  expect(text(await first.result)).not.toContain('two')
  expect(receipts()).toEqual([['a', second.id], ['a', first.id]])
})

it('a late or repeated answer settles only the card: the call took the first answer once', async () => {
  const q = ask('a', 'once?')
  answer(q.id, 'yes', 'a')
  answer(q.id, 'no', 'a')
  expect(text(await q.result)).toContain('yes')
  expect(text(await q.result)).not.toContain('no')
  expect(receipts()).toEqual([['a', q.id], ['a', q.id]])
})

it('a stopped call withdraws its card; an answer after that goes nowhere', async () => {
  const stop = new AbortController()
  const q = ask('a', 'stopped?', stop.signal)
  stop.abort()
  const result = await q.result
  expect(result.isError).toBe(true)
  expect(receipts()).toEqual([['a', q.id]])
  answer(q.id, 'late', 'a')
  expect(receipts()).toEqual([['a', q.id], ['a', q.id]])
})

it('a closed tab withdraws its pending questions with receipts; the other tab still gets its answer', async () => {
  const closed = ask('a', 'closed?')
  const kept = ask('b', 'kept?')
  cancelTabQuestions('a')
  expect(receipts()).toEqual([['a', closed.id]])
  expect((await closed.result).isError).toBe(true)
  answer(closed.id, 'late', 'a')
  answer(kept.id, 'yes', 'b')
  expect(text(await kept.result)).toContain('yes')
})

it('an empty answer is a dismissal of that question', async () => {
  const q = ask('a', 'skip?')
  answer(q.id, '   ', 'a')
  expect(text(await q.result)).toMatch(/dismissed/)
})

it.each([[PLAN_APPROVED, 1, /approved/], [PLAN_REJECTED, 0, /did not approve/]] as const)('a plan answered "%s" is the ExitPlanMode result and restores the pre-plan policy %i times', async (answerText, approvals, pattern) => {
  const approve = vi.fn(() => true)
  setupUiTools(win() as any, () => null, () => approve)
  const pending = exitPlanMode({ plan: 'do it' }, { tabId: 'a' })
  // The plan card (AskUserWidget) sends exactly these answers.
  answer(lastId(), answerText, 'a')
  expect(text(await pending)).toMatch(pattern)
  expect(approve).toHaveBeenCalledTimes(approvals)
})

it('rejects invalid and concurrent plans and cannot approve without a live plan', async () => {
  const task = new AbortController()
  const first = exitPlanMode({ plan: 'first' }, { tabId: 'a' })
  const id = lastId()
  const duplicate = exitPlanMode({ plan: 'second' }, { tabId: 'a', signal: task.signal })
  const invalid = exitPlanMode({ plan: {} }, { tabId: 'b', signal: task.signal })
  task.abort()
  answer(id, PLAN_APPROVED, 'a')
  expect(cards()).toHaveLength(1)
  for (const result of await Promise.all([first, duplicate, invalid])) expect(result.isError).toBe(true)
})

it('plan feedback typed on the card is returned to the plan call', async () => {
  const pending = exitPlanMode({ plan: 'do it' }, { tabId: 'a' })
  answer(lastId(), 'use a queue instead', 'a')
  expect(text(await pending)).toContain('use a queue instead')
})

it('a question with no chat tab to answer it is not shown as a card nobody can deliver', async () => {
  const result = await askUserQuestion({ question: 'where?' })
  expect(cards()).toEqual([])
  expect(text(result)).toContain('where?')
  const plan = await exitPlanMode({ plan: 'p' })
  expect(cards()).toEqual([])
  expect(text(plan)).toContain('p')
})

it('an answer to an unknown question still settles that card', () => {
  answer('gone', 'whatever', 'a')
  expect(receipts()).toEqual([['a', 'gone']])
})

it('EnterPlanMode puts the asking tab into plan mode, and reports an error when it could not', async () => {
  const entered: string[] = []
  setupUiTools(win() as any, () => null, undefined, tabId => { entered.push(tabId); return tabId === 'a' })
  const done = await enterPlanMode({}, { tabId: 'a' })
  expect(entered).toEqual(['a'])
  expect(done.isError).toBeFalsy()
  const refused = await enterPlanMode({}, { tabId: 'b' })
  expect(refused.isError).toBe(true)
  const unknown = await enterPlanMode({}, {})
  expect(unknown.isError).toBe(true)
  expect(entered).toEqual(['a', 'b'])
})

it('releases the pending question and cancellation listener if sending the card throws', async () => {
  const task = new AbortController()
  const broken = win()
  const send = broken.webContents.send
  broken.webContents.send = (...args) => {
    const count = send(...args)
    if (args[0] === 'ask-user-question') throw new Error('detached view')
    return count
  }
  setupUiTools(broken as any, () => 'a')
  await expect(askUserQuestion({ question: '?' }, { tabId: 'a', signal: task.signal })).rejects.toThrow('detached view')
  expect(getEventListeners(task.signal, 'abort')).toHaveLength(0)
  expect(receipts()).toEqual([['a', lastId()]])
  cancelTabQuestions('a')
  expect(receipts()).toHaveLength(1)
})

it('withdraws pending cards on host replacement and detaches only the disposed owner', async () => {
  const a = win(), b = win()
  setupUiTools(a as any, () => 'a')
  const task = new AbortController()
  const old = ask('a', 'first?', task.signal)
  setupUiTools(b as any, () => 'b')
  await flush()
  expect(old.settled()).toBe(true)
  expect((await old.result).isError).toBe(true)
  expect(getEventListeners(task.signal, 'abort')).toHaveLength(0)
  disposeUiTools(a as any)
  const kept = ask('b', 'second?')
  answer(kept.id, 'still here', 'b')
  expect(text(await kept.result)).toContain('still here')
  const pending = ask('b', 'last?')
  disposeUiTools(b as any)
  expect((await pending.result).isError).toBe(true)
  expect(ipc.handlers.has('ask-user-response')).toBe(false)
})

it('does not change plan mode after a cancellation or a host replacement', async () => {
  const task = new AbortController()
  const enter = vi.fn(() => true), approve = vi.fn()
  setupUiTools(win() as any, () => 'a', () => approve, enter)
  const plan = exitPlanMode({ plan: 'check' }, { tabId: 'a', signal: task.signal })
  answer(lastId(), PLAN_APPROVED, 'a')
  task.abort()
  expect((await plan).isError).toBe(true)
  expect((await enterPlanMode({}, { tabId: 'a', signal: task.signal })).isError).toBe(true)
  expect(enter).not.toHaveBeenCalled()
  expect(approve).not.toHaveBeenCalled()
  const another = exitPlanMode({ plan: 'again' }, { tabId: 'a' })
  answer(lastId(), PLAN_APPROVED, 'a')
  setupUiTools(win() as any, () => 'a', () => approve, enter)
  expect((await another).isError).toBe(true)
  expect(approve).not.toHaveBeenCalled()
})

it('reads the active tab only for calls without a context and never redirects an unowned call', async () => {
  let active = 'a'
  const enter = vi.fn(() => true)
  setupUiTools(win() as any, () => active, undefined, enter)
  active = 'b'
  expect((await enterPlanMode({})).isError).toBeFalsy()
  expect(enter).toHaveBeenCalledWith('b')
  expect((await enterPlanMode({}, { tabId: null })).isError).toBe(true)
  expect(enter).toHaveBeenCalledTimes(1)
})

it.each([
  {}, { question: '  ' }, { questions: 'not-json' }, { questions: [] },
  { questions: [null] }, { questions: [{ question: 'ok' }, {}] },
  { questions: [{ question: '?', options: [null] }] },
  { questions: [{ question: '?', options: [{ label: '  ' }] }] },
  { questions: [{ question: '?', options: 'one' }] },
])('rejects malformed prompts before publishing a card %#', async input => {
  const task = new AbortController()
  const result = askUserQuestion(input, { tabId: 'a', signal: task.signal })
  task.abort()
  expect((await result).isError).toBe(true)
  expect(sent).toEqual([])
})

it('preserves CLI JSON questions and legacy string options', async () => {
  const options = ['Blue', { label: 'Red', description: 'warm' }]
  const questions = JSON.stringify([{ header: 'Color', question: 'Which?', options, multiSelect: true }])
  const pending = askUserQuestion({ questions }, { tabId: 'a' })
  answer(lastId(), 'Blue', 'a')
  await pending
  expect(cards()[0]![2]).toMatchObject({
    question: 'Color\n\nWhich?', options: ['Blue', 'Red — warm'],
    questions: [{ question: 'Which?', header: 'Color', multiSelect: true, options: ['Blue', 'Red — warm'] }],
  })
  expect(text(await askUserQuestion({ message: 'Which?', options: ['Blue'] }))).toContain('Which?\nBlue')
})

it('a question of an earlier tab is shown again, answered by a message, and gives way to a new question', async () => {
  const messages: string[][] = []
  setupUiTools(win() as any, () => null, undefined, undefined,
    { conversation: () => 'chat', send: (tab: string, message: string) => { messages.push([tab, message]); return true }, hold: () => () => {} })
  const card = (requestId: string) => ({ requestId, question: 'color?', questions: [{ question: 'color?', options: [{ label: 'Blue' }] }], askedAt: 7 })
  reopenQuestion('b', card('left') as never)
  expect(cards()).toEqual([['ask-user-question', 'b', card('left')]])
  answer('left', 'Blue', 'b')
  await flush()
  expect(messages).toEqual([['b', 'You asked: color?\nMy answer: Blue']])
  expect(receipts()).toEqual([['b', 'left']])

  reopenQuestion('b', card('older') as never)
  const next = ask('b', 'size?')
  expect(receipts()).toEqual([['b', 'left'], ['b', 'older']])
  answer(next.id, 'Big', 'b')
  expect(text(await next.result)).toContain('Big')
  expect(messages).toHaveLength(1)
})

it('waits for durable acceptance of a reopened answer and retries with the same identity', async () => {
  let resolve!: (ok: boolean) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<boolean>((yes, no) => { resolve = yes; reject = no })
  const write = { promise, resolve, reject }
  const send = vi.fn((_tab: string, _message: string, _id: string) => write.promise)
  setupUiTools(win() as any, () => null, undefined, undefined,
    { conversation: () => 'chat', send, hold: () => () => {} })
  reopenQuestion('b', { requestId: 'left', question: 'color?', askedAt: 7 } as never)
  answer('left', 'Blue', 'b')
  answer('left', 'Red', 'b')
  expect(send).toHaveBeenCalledTimes(1)
  expect(receipts()).toEqual([])
  write.reject(new Error('storage unavailable'))
  await flush()
  expect(receipts()).toEqual([])
  expect(sent.some(([channel]) => channel === 'question-undelivered')).toBe(true)
  send.mockResolvedValueOnce(true)
  answer('left', 'Blue', 'b')
  await flush()
  expect(send.mock.calls[0]!.slice(0, 3)).toEqual(send.mock.calls[1]!.slice(0, 3))
  expect(receipts()).toEqual([['b', 'left']])
})

it('leaves Plan only after the host has stored approval of a reopened plan', async () => {
  let resolve!: (ok: boolean) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<boolean>((yes, no) => { resolve = yes; reject = no })
  const write = { promise, resolve, reject }
  const approve = vi.fn(() => true)
  setupUiTools(win() as any, () => null, () => approve, undefined,
    { conversation: () => 'chat', send: async (_tab, _text, _id, accepted) => {
      if (!await write.promise) return false
      accepted?.()
      return true
    }, hold: () => () => {} })
  reopenQuestion('b', { requestId: 'old', isPlanApproval: true, plan: 'build', askedAt: 7 } as never)
  answer('old', PLAN_APPROVED, 'b')
  expect(approve).not.toHaveBeenCalled()
  expect(receipts()).toEqual([])
  write.resolve(true)
  await flush()
  expect(approve).toHaveBeenCalledTimes(1)
  expect(receipts()).toEqual([['b', 'old']])
})
