import assert from 'node:assert/strict'
import type { EventEmitter } from 'node:events'
import type { WebSocket } from 'ws'
import { waitFrame } from './runtime-protocol.js'

export async function assertTodoApproval(
  peer: WebSocket, upstream: any[], events: EventEmitter, view: any[], viewEvents: EventEmitter,
  approve: (requestId: string) => void,
) {
  const first = { taskId: 'first', content: 'Private subject', status: 'in_progress' }
  const second = { ...first, taskId: 'second', status: 'completed' }
  const completed = [{ ...second }, { ...first, status: 'completed' }]
  const start = view.length
  async function write(requestId: string, todos: typeof completed, outcome?: boolean) {
    peer.send(JSON.stringify({ type: 'mcp:call', requestId, toolName: 'TodoWrite', taskCompletionHook: true, taskCreationHook: true, input: { todos } }))
    await waitFrame(view, viewEvents, f => f.channel === 'permission-request' && f.args[1].requestId === requestId, requestId)
    assert.equal(upstream.some(f => f.type === 'mcp:todo-check' && f.requestId === requestId), false)
    approve(requestId)
    const reply = () => waitFrame(upstream, events, f => f.type === 'mcp:response' && f.requestId === requestId, requestId)
    if (outcome !== undefined) {
      const check = await waitFrame(upstream, events, f => f.type === 'mcp:todo-check' && f.requestId === requestId, requestId)
      assert.deepEqual(check, requestId === 'todo-seed'
        ? { type: 'mcp:todo-check', requestId, ids: [], createdIds: ['first', 'second'] }
        : { type: 'mcp:todo-check', requestId, ids: ['first'] })
      peer.send(JSON.stringify({ type: 'mcp:todo-result', requestId, allowed: outcome, reason: outcome ? undefined : 'blocked' }))
    }
    const response = await reply()
    assert.equal(Boolean(response.result.isError), outcome === false)
  }
  await write('todo-seed', [first, second], true)
  await write('todo-blocked', completed, false)
  await write('todo-approved', completed, true)
  await write('todo-duplicate', completed)
  assert.equal(upstream.filter(f => f.type === 'mcp:todo-check').length, 3)
  assert.deepEqual(view.slice(start).filter(f => f.channel === 'permission-request').map(f => f.args[1].toolName),
    ['TodoWrite', 'TodoWrite', 'TodoWrite', 'TodoWrite'])
}
