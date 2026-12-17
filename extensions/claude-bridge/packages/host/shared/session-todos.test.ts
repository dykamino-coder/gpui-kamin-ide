import { expect, it } from 'vitest'
import { SessionTodos } from './session-todos'

const write = (id: string, _pos: number, clear = false) => ({
  type: 'assistant', _pos, message: { content: [{ type: 'tool_use', name: 'mcp__bridge__TodoWrite', id,
    input: { todos: clear ? [] : [{ content: id, status: 'pending' }] } }] },
})
const receipt = (tool_use_id: string, _pos?: number, is_error = false) => ({
  type: 'user', _pos, message: { content: [{ type: 'tool_result', tool_use_id, is_error }] },
})

it('orders only confirmed writes from reverse pages, then honors live corrections and clears', () => {
  const rows = [
    receipt('b', 5, true), write('pending', 6), receipt('b', 4), write('b', 3),
    receipt('a', 2), write('a', 1),
  ]
  const session = new SessionTodos(() => rows)
  expect(JSON.parse(session.json!)[0].content).toBe('a')
  rows.push(receipt('b'))
  session.historyChanged()
  expect(JSON.parse(session.json!)[0].content).toBe('b')
  session.restoreMirror([write('mirror', 1), receipt('mirror', 2)])
  rows.push(write('clear', 7, true), receipt('clear'))
  session.historyChanged()
  expect(session.json).toBeUndefined()
})

it('ignores unrelated results, malformed writes and receipts older than their call', () => {
  const session = new SessionTodos(() => [
    write('late', 10), receipt('late', 9),
    { type: 'user', _pos: 7, message: { content: [{ type: 'tool_result', tool_use_id: 'large',
      get content(): never { throw Error('read unrelated result') } }] } },
    receipt('invalid', 6), { ...write('invalid', 5), message: { content: [
      { type: 'tool_use', name: 'TodoWrite', id: 'invalid', input: { todos: [{}] } },
    ] } },
    receipt('saved', 2), write('saved', 1),
  ])
  expect(JSON.parse(session.json!)[0].content).toBe('saved')
})
