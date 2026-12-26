import { afterEach, expect, it, vi } from 'vitest'
import { SessionTodos } from '@kamin/bridge-host/shared/session-todos'
import { checkTaskChanges } from '@kamin/bridge-client/host'
import type { PendingMcpExecution } from './mcp-call-ctx.test-support'
import { executeTool } from '@kamin/bridge-host/main/mcp/executor'

vi.mock('vscode', () => ({}))
afterEach(() => vi.useRealTimers())

it.each(['timeout', 'cancel', 'veto', 'change', 'removed', 'allow'] as const)(
  'only commits the original approved todo replacement after %s', async outcome => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const call: PendingMcpExecution = { controller, toolName: 'TodoWrite', input: {} }
    const send = vi.fn()
    const ctx = { send, pendingMcpCalls: new Map([['write', call]]) }
    const item = { content: 'First', taskId: 'a', status: 'pending' }
    const before = JSON.stringify([item])
    const todos = { json: before }
    const write = executeTool('TodoWrite', { todos: [{ ...item, status: 'completed' }] }, {
      todos, signal: controller.signal, checkTaskChanges: ids => checkTaskChanges(ctx, call, 'write', ids),
    })
    expect(send).toHaveBeenCalledWith({ type: 'mcp:todo-check', requestId: 'write', ids: ['a'] })
    const finish = call.finishTaskHook!
    if (outcome === 'cancel') controller.abort()
    if (outcome === 'timeout') vi.advanceTimersByTime(15001)
    if (outcome === 'removed') ctx.pendingMcpCalls.delete('write')
    if (outcome === 'change') todos.json = '[]'
    finish(outcome !== 'veto')
    finish(true)
    const response = await write
    expect(call.finishTaskHook).toBeUndefined()
    expect(Boolean(response.isError)).toBe(outcome !== 'allow')
    if (outcome === 'allow') expect(JSON.parse(todos.json)[0].status).toBe('completed')
    else expect(todos.json).toBe(outcome === 'change' ? '[]' : before)
    expect(vi.getTimerCount()).toBe(0)
  },
)

it('checks creation and completion together without classifying moves or renames as new', async () => {
  const a = { taskId: 'a', content: 'A', status: 'pending' }
  const b = { ...a, taskId: 'b' }
  const before = JSON.stringify([a, b])
  const todos = { json: before }
  const checkTaskChanges = vi.fn(async () => 'blocked')
  const result = await executeTool('TodoWrite', {
    todos: [{ ...b, content: 'renamed' }, { ...a, status: 'completed' }, { ...a, taskId: 'c' }],
  }, { todos, checkTaskChanges })
  expect(checkTaskChanges).toHaveBeenCalledExactlyOnceWith(['a'], ['c'])
  expect(result.isError).toBe(true)
  expect(todos.json).toBe(before)
})

it.each(['clear', 'switch', 'replace and revert'])('rejects a late task approval after %s even when the list looks unchanged', async action => {
  const todos = new SessionTodos()
  let approve!: () => void
  const gate = new Promise<undefined>(resolve => { approve = () => resolve(undefined) })
  const item = { taskId: 'a', content: 'First', status: 'pending' }
  const write = executeTool('TodoWrite', { todos: [item] }, { todos, checkTaskChanges: () => gate })
  if (action === 'switch') todos.nextSession()
  else {
    if (action === 'replace and revert') await executeTool('TodoWrite', { todos: [item] }, { todos })
    await executeTool('TodoWrite', { todos: [] }, { todos })
  }
  approve()
  expect((await write).isError).toBe(true)
  expect(todos.json).toBeUndefined()
})

it('keeps malformed local state intact and never sends a speculative event', async () => {
  const todos = { json: '[truncated' }
  const checkTaskChanges = vi.fn()
  const result = await executeTool('TodoWrite', {
    todos: [{ taskId: 'a', content: 'Test', status: 'completed' }],
  }, { todos, checkTaskChanges })
  expect(result.isError).toBe(true)
  expect(todos.json).toBe('[truncated')
  expect(checkTaskChanges).not.toHaveBeenCalled()
})
