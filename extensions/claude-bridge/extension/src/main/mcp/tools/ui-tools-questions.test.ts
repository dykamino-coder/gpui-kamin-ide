import { beforeEach, expect, it, vi } from 'vitest'

// AskUserQuestion answers: delivered only to the tab that asked, each answer
// leaves a receipt for the card, and a closed tab takes its questions along.

const ipc = vi.hoisted(() => ({ handlers: new Map<string, (...args: any[]) => void>() }))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: { on: (channel: string, fn: (...args: any[]) => void) => ipc.handlers.set(channel, fn) } }))
import { askUserQuestion, cancelTabQuestions, enterPlanMode, exitPlanMode, setupUiTools } from './ui-tools'
import { PLAN_APPROVED, PLAN_REJECTED } from '../../../../../webview/shared/plan-approval'

const sent: Array<[string, ...unknown[]]> = []
const typed: Array<[string, string]> = []
beforeEach(() => {
  sent.length = 0; typed.length = 0
  const win = { isDestroyed: () => false, webContents: { send: (...args: [string, ...unknown[]]) => sent.push(args) } }
  setupUiTools(win as any, () => null, (tabId, text) => typed.push([tabId, text]))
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
  setupUiTools(win as any, () => null, (tabId, text) => typed.push([tabId, text]), approve)
  await exitPlanMode({ plan: 'do it' }, { tabId: 'a' })
  const id = (sent.filter(([channel]) => channel === 'ask-user-question').at(-1)![2] as { requestId: string }).requestId
  // The plan card (AskUserWidget) sends exactly these answers.
  answer(id, answerText, 'a')
  expect(approve).toHaveBeenCalledTimes(approvals)
  expect(typed[0]).toEqual(['a', answerText])
})

it('an answer to an unknown question still settles that card', () => {
  answer('gone', 'whatever', 'a')
  expect(typed).toEqual([])
  expect(receipts()).toEqual([['a', 'gone']])
})

it('EnterPlanMode puts the asking tab into plan mode, and reports an error when it could not', async () => {
  const entered: string[] = []
  const win = { isDestroyed: () => false, webContents: { send: (...args: [string, ...unknown[]]) => sent.push(args) } }
  setupUiTools(win as any, () => null, (tabId, text) => typed.push([tabId, text]), undefined,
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