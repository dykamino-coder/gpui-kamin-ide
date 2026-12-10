import { beforeEach, expect, it, vi } from 'vitest'

// AskUserQuestion answers: the answer is the result of that very tool call,
// keyed by its card's request id — delivered only to the tab that asked, each
// answer leaves a receipt for the card, nothing is ever typed into the chat,
// and a late, repeated or stopped answer never becomes a message of its own.

const ipc = vi.hoisted(() => ({ handlers: new Map<string, (...args: any[]) => void>() }))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: { on: (channel: string, fn: (...args: any[]) => void) => ipc.handlers.set(channel, fn) } }))
import { askUserQuestion, cancelTabQuestions, enterPlanMode, exitPlanMode, setupUiTools } from './ui-tools'
import { PLAN_APPROVED, PLAN_REJECTED } from '../../../../../webview/shared/plan-approval'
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
  const approve = vi.fn()
  setupUiTools(win() as any, () => null, approve)
  const pending = exitPlanMode({ plan: 'do it' }, { tabId: 'a' })
  // The plan card (AskUserWidget) sends exactly these answers.
  answer(lastId(), answerText, 'a')
  expect(text(await pending)).toMatch(pattern)
  expect(approve).toHaveBeenCalledTimes(approvals)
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
