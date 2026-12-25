// The plan and the todo list of a chat, read as it grows.
import { beforeEach, expect, it } from 'vitest'
import { createPlanReader, createTodoReader, projectTaskRows, type ChatBlock, type ChatRow, type PlanSnapshot, type TodoSnapshot } from '../../chat-view.js'

const call = (id: string, name: string, input: unknown): ChatRow => ({
  type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] },
})
const result = (tool_use_id: string, content?: ChatBlock['content'], is_error = false): ChatRow => ({
  type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id, content: content ?? '', is_error }] },
})
const base = [
  call('create', 'TaskCreate', { subject: 'original' }),
  result('create', 'Task #42 created successfully'),
  call('todos', 'mcp__user-tools__TodoWrite', { todos: [{ content: 'todo', status: 'pending' }] }),
]
let readers = { plan: createPlanReader(), todos: createTodoReader() }
let plan: PlanSnapshot | null = null
let todos: TodoSnapshot | null = null
beforeEach(() => { readers = { plan: createPlanReader(), todos: createTodoReader() } })
/** `unchanged`: the first rows that are those of the last call. */
function show(rows: readonly ChatRow[], unchanged = 0) {
  plan = readers.plan.read({ rows, unchanged })
  todos = readers.todos.read({ rows, unchanged })
}

it('restores an optimistic todo after a late successful receipt supersedes an error', () => {
  const rows = [...base, result('todos', 'failed', true)]
  show(rows)
  expect(todos).toBeNull()
  show([...rows, result('todos', 'ok')], Infinity)
  expect(todos?.items[0]?.content).toBe('todo')
  show([...rows, result('todos', 'ok')])
  expect(todos?.items[0]?.content).toBe('todo')
})

it('rolls back a denied todo without scanning unrelated history again', () => {
  let reads = 0
  const unrelated = { type: 'assistant', get message() { reads++; return { role: 'assistant', content: 'text' } } }
  const next = call('next', 'TodoWrite', { todos: [{ content: 'other', status: 'pending' }] })
  const rows = [...base, unrelated, next]
  show(rows)
  expect(todos?.items[0]?.content).toBe('other')
  reads = 0
  show([...rows, result('next', 'denied', true)], Infinity)
  expect(todos?.items[0]?.content).toBe('todo')
  expect(reads).toBe(0)
})

it('keeps confirmed ids and failed edits after a large unrelated tool result', () => {
  show([...base, call('edit', 'TaskUpdate', { taskId: '42', status: 'deleted' }),
    result('edit', 'denied', true), result('large', 'x'.repeat(24_000_001))])
  expect(plan?.tasks).toMatchObject([{ id: '42', subject: 'original' }])
})

it('never materializes unrelated tool output while computing a plan', () => {
  const image: ChatBlock = { type: 'image', get source(): never { throw Error('read image') } }
  show([...base, result('image', [image])])
  expect(plan?.tasks[0]?.id).toBe('42')
})

it('shares untouched tasks and isolates edits, deletion and rollback across snapshots', () => {
  const start = [...base,
    call('b', 'TaskCreate', { subject: 'second', metadata: { x: 1, y: 2 } }),
    result('b', 'Task #43 created successfully'),
    call('c', 'TaskCreate', { subject: 'last' }), result('c', 'Task #44 created successfully')]
  show(start)
  const before = plan!
  const edits = [...start,
    call('del', 'TaskUpdate', { taskId: 42, status: 'deleted' }),
    call('md', 'TaskUpdate', { taskId: '43', metadata: { x: null } }),
    call('done', 'TaskUpdate', { taskId: '43', status: 'completed' })]
  show(edits, Infinity)
  const after = plan!
  expect(after.tasks[1]).toBe(before.tasks[2])
  expect(before.tasks[1]).toMatchObject({ status: 'pending', metadata: { x: 1, y: 2 } })
  expect(after.tasks[0]?.metadata).toEqual({ y: 2 })
  expect(after.completed).toBe(1)
  const confirmed = [...edits, result('done', 'ok')]
  show(confirmed, Infinity)
  expect(plan).toBe(after)
  show([...confirmed, result('del', 'denied', true), result('done', 'denied', true)], Infinity)
  expect(plan?.total).toBe(3)
  expect(plan?.completed).toBe(0)
  expect(after.tasks[0]?.status).toBe('completed')
  show([...confirmed, result('done', 'denied', true), result('done', 'ok')], confirmed.length)
  expect(plan?.completed).toBe(1)
})

it('handles late confirmations, updates, refusals and replacements at a stable length', () => {
  show([base[0]!])
  expect(plan?.tasks[0]?.id).toBe('live-1')
  show(base, Infinity)
  expect(plan?.tasks[0]?.id).toBe('42')
  const initial = todos
  const updated = [...base, call('edit', 'TaskUpdate', { taskId: '42', status: 'completed' })]
  show(updated, Infinity)
  expect(plan?.completed).toBe(1)
  expect(todos).toBe(initial)
  show([...updated, result('edit', 'denied', true), result('todos', 'denied', true)], Infinity)
  expect(plan?.completed).toBe(0)
  expect(todos).toBeNull()
  show([...updated, result('edit', 'ok'), result('todos', 'ok')], updated.length)
  expect(plan?.completed).toBe(1)
  expect(todos?.total).toBe(1)
})

it('pairs an early confirmation and the latest result inside a combined response', () => {
  const early = result('create', 'Task #17 created successfully')
  show([early])
  expect(plan).toBeNull()
  show([early, base[0]!], Infinity)
  expect(plan?.tasks[0]?.id).toBe('17')
  const mixed: ChatRow = { type: 'user', message: { role: 'user', content: [
    { type: 'tool_result', tool_use_id: 'create', is_error: true },
    { type: 'tool_result', tool_use_id: 'create', content: 'Task #31 created successfully' },
    { type: 'tool_result', tool_use_id: 'other', content: 'Task #18 created successfully' },
  ] } }
  show([early, base[0]!, mixed], Infinity)
  expect(plan?.tasks[0]?.id).toBe('31')
})

it('starts from the lists of the server and applies only the rows after them', () => {
  const history = { end: 100, rows: base }
  const old = { ...call('old', 'TodoWrite', { todos: [] }), _pos: 40 }
  const edit = { ...call('edit', 'TaskUpdate', { taskId: '42', status: 'completed' }), _pos: 120 }
  expect(createTodoReader().read({ rows: [old, edit], history })?.items[0]?.content).toBe('todo')
  const reader = createPlanReader()
  expect(reader.read({ rows: [old], history })?.completed).toBe(0)
  expect(reader.read({ rows: [old, edit], history, unchanged: 1 })?.completed).toBe(1)
  expect(reader.read({ rows: [old, edit], history: { end: 200, rows: [] }, unchanged: 2 })).toBeNull()
})

it('reads the same lists from the rows cut to what they need', () => {
  const failures = new Set<string>()
  const cut = projectTaskRows([...base, result('todos', 'x'.repeat(5000), true)], failures)
  expect([...failures]).toEqual(['todos'])
  expect(JSON.stringify(cut).length).toBeLessThan(1000)
  expect(createPlanReader().read({ rows: cut })?.tasks[0]).toMatchObject({ id: '42', subject: 'original' })
  expect(createTodoReader().read({ rows: cut })).toBeNull()
  cut.push(...projectTaskRows([result('todos', 'ok')], failures))
  expect(createTodoReader().read({ rows: cut })?.total).toBe(1)
  expect(failures.size).toBe(0)
})
