import { beforeEach, expect, it, vi } from 'vitest'

// AskUserQuestion answers: delivered only to the tab that asked, each answer
// leaves a receipt for the card, and a closed tab takes its questions along.

const ipc = vi.hoisted(() => ({ handlers: new Map<string, (...args: any[]) => void>() }))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: { on: (channel: string, fn: (...args: any[]) => void) => ipc.handlers.set(channel, fn) } }))
import { askUserQuestion, cancelTabQuestions, enterPlanMode, exitPlanMode, setupUiTools } from './ui-tools'
import { PLAN_APPROVED, PLAN_REJECTED } from '../../../../../webview/shared/plan-approval'

const sent: Array<[string, ...unknown[]]> = []
const typed: Array<[string, string]> = []
let chatTakesInput = true
const type = (tabId: string, text: string): boolean => {
  if (!chatTakesInput) return false
  typed.push([tabId, text])
  return true
}
beforeEach(() => {
  sent.length = 0; typed.length = 0; chatTakesInput = true
  const win = { isDestroyed: () => false, webContents: { send: (...args: [string, ...unknown[]]) => sent.push(args) } }
  setupUiTools(win as any, () => null, type)
})
async function ask(tabId: string, question: string): Promise<string> {
  await askUserQuestion({ question }, { tabId })
  return (sent.filter(([channel]) => channel === 'ask-user-question').at(-1)![2] as { requestId: string }).requestId
}
const answer = (...args: unknown[]) => ipc.handlers.get('ask-user-response')!({}, ...args)
const receipts = () => sent.filter(([channel]) => channel === 'ask-user-resolved').map(([, tab, data]) => [tab, (data as any).requestId])

it('answers reach only the asking tab, each with one receipt, and a second question keeps the first', async () => {
  const first = await ask('a', 'first?')
  const second = await ask('a', 'second?')
  answer(second, 'two', 'b')
  expect(typed).toEqual([])
  expect(receipts()).toEqual([])
  answer(second, 'two', 'a')
  expect(typed).toEqual([['a', 'two'], ['a', '\r']])
  expect(receipts()).toEqual([['a', second]])
  answer(first, 'one')
  expect(typed.slice(2)).toEqual([['a', 'one'], ['a', '\r']])
  expect(receipts()).toEqual([['a', second], ['a', first]])
})

it('a closed tab cancels its pending questions with receipts; a late answer types nothing', async () => {
  const closed = await ask('a', 'closed?')
  const kept = await ask('b', 'kept?')
  cancelTabQuestions('a')
  expect(receipts()).toEqual([['a', closed]])
  answer(closed, 'late', 'a')
  expect(typed).toEqual([])
  answer(kept, 'yes', 'b')
  expect(typed).toEqual([['b', 'yes'], ['b', '\r']])
})

it.each([[PLAN_APPROVED, 1], [PLAN_REJECTED, 0]] as const)('a plan answered "%s" from the plan card restores the pre-plan policy %i times', async (answerText, approvals) => {
  const approve = vi.fn()
  const win = { isDestroyed: () => false, webContents: { send: (...args: [string, ...unknown[]]) => sent.push(args) } }
  setupUiTools(win as any, () => null, type, approve)
  await exitPlanMode({ plan: 'do it' }, { tabId: 'a' })
  const id = (sent.filter(([channel]) => channel === 'ask-user-question').at(-1)![2] as { requestId: string }).requestId
  // The plan card (AskUserWidget) sends exactly these answers.
  answer(id, answerText, 'a')
  expect(approve).toHaveBeenCalledTimes(approvals)
  expect(typed[0]).toEqual(['a', answerText])
})

const undelivered = () => sent.filter(([channel]) => channel === 'question-undelivered').map(([, tab, data]) => [tab, (data as any).requestId, (data as any).kind])

it('an answer the chat cannot take keeps the question open and tells its card; a retry delivers it once', async () => {
  const id = await ask('a', 'still there?')
  chatTakesInput = false
  answer(id, 'yes', 'a')
  expect(typed).toEqual([])
  expect(receipts()).toEqual([])
  expect(undelivered()).toEqual([['a', id, 'askUser']])
  chatTakesInput = true
  answer(id, 'yes', 'a')
  expect(typed).toEqual([['a', 'yes'], ['a', '\r']])
  expect(receipts()).toEqual([['a', id]])
  answer(id, 'yes', 'a')
  expect(typed).toHaveLength(2)
})

it('a question with no chat tab to answer it is not shown as a card nobody can deliver', async () => {
  const result = await askUserQuestion({ question: 'where?' })
  expect(sent.filter(([channel]) => channel === 'ask-user-question')).toEqual([])
  expect(result.content[0]!.text).toContain('where?')
  expect(result.content[0]!.text).not.toBe('The user is still answering this question in the UI. Their reply will arrive as the next user message — do not act yet, wait for it.')
  const plan = await exitPlanMode({ plan: 'p' })
  expect(sent.filter(([channel]) => channel === 'ask-user-question')).toEqual([])
  expect(plan.content[0]!.text).toContain('p')
})

it('an answer to an unknown question still settles that card', () => {
  answer('gone', 'whatever', 'a')
  expect(typed).toEqual([])
  expect(receipts()).toEqual([['a', 'gone']])
})

it('EnterPlanMode puts the asking tab into plan mode, and reports an error when it could not', async () => {
  const entered: string[] = []
  const win = { isDestroyed: () => false, webContents: { send: (...args: [string, ...unknown[]]) => sent.push(args) } }
  setupUiTools(win as any, () => null, (tabId, text) => { typed.push([tabId, text]); return true }, undefined,
    tabId => { entered.push(tabId); return tabId === 'a' })
  const done = await enterPlanMode({}, { tabId: 'a' })
  expect(entered).toEqual(['a'])
  expect(done.isError).toBeFalsy()
  const refused = await enterPlanMode({}, { tabId: 'b' })
  expect(refused.isError).toBe(true)
  const unknown = await enterPlanMode({}, {})
  expect(unknown.isError).toBe(true)
  expect(entered).toEqual(['a', 'b'])
})