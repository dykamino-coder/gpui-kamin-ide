// The host-side pieces of a tab (@kamin/bridge-client/host) driven through
// recording ports: tool calls, questions, the Commands view and deletion.
import { afterEach, expect, it, vi } from 'vitest'
import {
  CONNECTION_LOST,
  ConversationDeletion,
  TabCommands,
  TabElicitations,
  TabMcpCalls,
  sameData,
  utf8Length,
  type McpCall,
  type McpCallsPort,
  type McpOutcome,
} from '../host.js'

afterEach(() => vi.useRealTimers())

function calls() {
  const sent: { type: string; [field: string]: unknown }[] = []
  const endings: unknown[] = []
  const results = { attach: vi.fn(), detach: vi.fn(), dispose: vi.fn(), acknowledge: vi.fn(), deliver: vi.fn(async (_s: string, o: McpOutcome) => o) }
  const port: McpCallsPort<McpCall, McpOutcome> = {
    send: (frame) => void sent.push(frame),
    sendNow: () => true,
    socket: () => 'socket',
    authenticated: () => true,
    hibernating: () => false,
    results,
    executor: () => {
      throw new Error('no executor in this test')
    },
    existingExecutor: () => undefined,
    announce: vi.fn(),
    run: async () => {},
    activity: (_id, _call, ending) => void endings.push(ending),
    deliveryFailed: vi.fn(),
    nextSession: vi.fn(),
    shells: { snapshot: () => ['shell'], stop: vi.fn() },
    warn: () => {},
  }
  const tab = new TabMcpCalls<McpCall, McpOutcome>(port)
  return { tab, port, sent, endings, results }
}

const call = (taskOwner?: string): McpCall => ({ toolName: 'Read', input: {}, taskOwner })

it('delivers an outcome through the outbox of the current session and ends the call', async () => {
  const { tab, endings, results } = calls()
  tab.confirmed('s1')
  tab.calls.set('r1', call())
  await tab.deliver({ type: 'mcp:response', requestId: 'r1', result: 'ok' })
  expect(results.deliver).toHaveBeenCalledWith('s1', expect.objectContaining({ requestId: 'r1', result: 'ok' }))
  expect(endings).toEqual([expect.objectContaining({ type: 'mcp:response' })])
  expect(tab.calls.size).toBe(0)
})

it('reports a delivery without a server session as failed', async () => {
  const { tab, port, endings } = calls()
  tab.calls.set('r1', call())
  await tab.deliver({ type: 'mcp:denied', requestId: 'r1', reason: 'no' })
  expect(port.deliveryFailed).toHaveBeenCalledOnce()
  expect(endings).toEqual([{ status: 'failed', result: 'Delivery failed: Error: MCP server session ended' }])
})

it('ends the calls of a replaced session and ignores a repeated offer', () => {
  const { tab, port, endings } = calls()
  tab.owner = 'me'
  tab.confirmed('s1')
  tab.calls.set('mine', call('me'))
  tab.calls.set('legacy', call())
  expect(tab.receive({ type: 'mcp:call', requestId: 'r9' })).toBe(false)
  expect(tab.receive({ type: 'mcp:call', requestId: 'r9' })).toBe(true)
  tab.confirmed('s2')
  expect([...tab.calls.keys()]).toEqual(['mine'])
  expect(endings).toEqual([{ status: 'denied', result: 'MCP call cancelled: session ended' }])
  expect(port.nextSession).toHaveBeenCalledOnce()
  expect(tab.recent.size).toBe(0)
  tab.detached(true)
  expect(tab.calls.size).toBe(0)
  expect(tab.sessionId).toBeNull()
})

it('reports running calls and shells, and answers hooks and cancels', () => {
  const { tab, sent } = calls()
  const running = { ...call(), output: { last: () => 'tail' }, finishTaskHook: vi.fn(), controller: { abort: vi.fn(), signal: { aborted: false } } }
  tab.calls.set('r1', running)
  expect(tab.receive({ type: 'commands:request' })).toBe(true)
  expect(sent.at(-1)).toEqual({ type: 'commands:report', report: { calls: [{ id: 'r1', output: 'tail' }], shells: ['shell'] } })
  tab.receive({ type: 'mcp:todo-result', requestId: 'r1', allowed: true })
  expect(running.finishTaskHook).toHaveBeenCalledWith(true, undefined)
  tab.receive({ type: 'mcp:cancel', requestId: 'r1' })
  expect(running.controller.abort).toHaveBeenCalledOnce()
  expect(tab.receive({ type: 'session:output' })).toBe(false)
})

it('keeps an unanswered card through a transport loss and its reattach, and ends it with the session', () => {
  const { tab, results } = calls()
  tab.confirmed('s1')
  const finishPermissionHook = vi.fn()
  const finishTaskHook = vi.fn()
  tab.calls.set('r1', { ...call(), finishPermissionHook, finishTaskHook })
  const asked = vi.fn()
  tab.permissions.set('r1', asked)
  // Two cuts and the reattach of the same server session: the server keeps the
  // call (the reattach reports it), so the person's card stays answerable.
  tab.lost()
  tab.lost()
  tab.confirmed('s1')
  expect(results.detach).toHaveBeenCalledTimes(2)
  expect(asked).not.toHaveBeenCalled()
  expect(tab.permissions.get('r1')).toBe(asked)
  // A check that waits on the server's own answer cannot get it over the lost socket.
  expect(finishPermissionHook).toHaveBeenCalledWith(false, 'Permission request disconnected')
  expect(finishTaskHook).toHaveBeenCalledWith(false, 'Permission request disconnected')
  // Another session closes it automatically, with the connection's reason.
  tab.confirmed('s2')
  expect(asked).toHaveBeenCalledWith('disconnected')
})

it('closes an open approval with the connection reason when its session ends for good', () => {
  const { tab } = calls()
  tab.confirmed('s1')
  tab.calls.set('r1', call())
  const asked = vi.fn()
  tab.permissions.set('r1', asked)
  tab.detached(false)
  expect(asked).not.toHaveBeenCalled()
  tab.detached(true)
  expect(asked).toHaveBeenCalledWith('disconnected')
})

it('after a reattach closes only the approvals the server no longer holds', () => {
  const { tab } = calls()
  tab.confirmed('s1')
  const held = vi.fn()
  const gone = vi.fn()
  const task = vi.fn()
  tab.calls.set('held', call())
  tab.calls.set('gone', call())
  tab.calls.set('task', call('owner'))
  tab.permissions.set('held', held)
  tab.permissions.set('gone', gone)
  tab.permissions.set('task', task)
  tab.reconcile(['held'])
  expect(held).not.toHaveBeenCalled()
  expect(gone).toHaveBeenCalledWith('disconnected')
  // A task-owned call reconciles through the executor journal instead.
  expect(task).not.toHaveBeenCalled()
})

it('retains an offline answer until the same session asks for it again', () => {
  const port = { send: vi.fn(() => false), asked: vi.fn(), resolved: vi.fn() }
  const questions = new TabElicitations(port)
  expect(questions.respond('q1', 'accept')).toBe('unknown')
  questions.asked({ requestId: 'q1', toolName: 't', message: 'm' })
  expect(questions.respond('q1', 'accept')).toBe('answered')
  expect(port.resolved).not.toHaveBeenCalled()
  expect(questions.asked({ requestId: 'q1', toolName: 't', message: 'm' })).toBe(false)
  port.send.mockReturnValue(true)
  expect(questions.respond('q1', 'deny')).toBe('unknown')
  questions.reconcile(['q1'])
  expect(port.send).toHaveBeenLastCalledWith({ type: 'elicitation:response', requestId: 'q1', action: 'accept' })
  expect(port.resolved).toHaveBeenCalledExactlyOnceWith('q1')
  questions.settle('q1')
  questions.asked({ requestId: 'q2', toolName: 't', message: 'm' })
  questions.withdrawAll()
  expect(questions.has('q2')).toBe(false)
  expect(port.resolved).toHaveBeenLastCalledWith('q2', CONNECTION_LOST)
})

it('after a reattach closes the questions the server no longer asks, as lost with the connection', () => {
  const port = { send: vi.fn(() => true), asked: vi.fn(), resolved: vi.fn() }
  const questions = new TabElicitations(port)
  questions.asked({ requestId: 'kept', toolName: 't', message: 'm' })
  questions.asked({ requestId: 'gone', toolName: 't', message: 'm' })
  questions.reconcile(['kept'])
  expect(questions.has('kept')).toBe(true)
  expect(questions.has('gone')).toBe(false)
  expect(port.resolved).toHaveBeenCalledExactlyOnceWith('gone', CONNECTION_LOST)
  // The closed card takes no answer any more.
  expect(questions.respond('gone', 'accept')).toBe('unknown')
})

it('settles a deletion by the server, replaces an older one and times out as unknown', async () => {
  vi.useFakeTimers()
  let ready = false
  const request = vi.fn()
  const deletion = new ConversationDeletion({ ready: () => ready, request })
  await expect(deletion.delete('c1')).resolves.toMatchObject({ ok: false })
  ready = true
  const first = deletion.delete('c1')
  const second = deletion.delete('c1')
  await expect(first).resolves.toEqual({ ok: false, error: 'A newer deletion of this conversation replaced this one.' })
  deletion.settle('c1', true)
  await expect(second).resolves.toEqual({ ok: true })
  const late = deletion.delete('c2', 1000)
  vi.advanceTimersByTime(1000)
  await expect(late).resolves.toMatchObject({ ok: false })
  expect(request).toHaveBeenCalledTimes(3)
})

it('merges server tasks with local shells and publishes only changes', () => {
  const published: unknown[] = []
  const shells = {
    snapshot: () => [{ id: 'shell:1' }],
    onChange: () => () => {},
    stop: vi.fn(),
    clearCompleted: vi.fn(),
    row: (shell: { id: string }) => ({ id: shell.id, status: 'running', background: true, startedAt: 1 }),
  }
  const view = new TabCommands(shells, (_event, value) => void published.push(value))
  const task = { id: 'task:2', status: 'running', background: false, startedAt: 2 }
  view.receive({ sessionId: 's', commands: [task, { ...task, id: 'shell:1' }] })
  view.receive({ sessionId: 's', commands: [task, { ...task, id: 'shell:1' }] })
  expect(published).toEqual([{ sessionId: 's', serverAvailable: true, commands: [shells.row({ id: 'shell:1' }), task] }])
  const send = vi.fn()
  view.action('stop', 'task:2', 's', send)
  expect(send).toHaveBeenCalledWith({ type: 'commands:stop', id: 'task:2' })
  view.dispose()
  expect(sameData({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true)
  expect(sameData({ a: 1 }, { a: 1, b: undefined })).toBe(false)
})

it('measures UTF-8 like the runtime encoder, surrogate pairs included', () => {
  for (const text of ['', 'ascii', 'Привет', '漢字', 'a😀b', '\ud800 lone', 'x\udc00'])
    expect(utf8Length(text)).toBe(new TextEncoder().encode(text).length)
})
