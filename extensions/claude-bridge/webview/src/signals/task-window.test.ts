import { expect, it } from 'vitest'
import type { JsonlEntryData, ContentBlock } from '../types/jsonl'
import { jsonlEntriesByTab } from './jsonl'
import { bumpStructureVersion, forgetStructure } from './jsonl-structure'
import { activeTabId } from './tabs'
import { activePlan } from './plan'
import { activeTodos } from './todos'
import { projectTabTasks } from './jsonl-project'

const call = (id: string, name: string, input: unknown): JsonlEntryData => ({
  type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] },
})
const result = (tool_use_id: string, content: ContentBlock['content'], is_error = false): JsonlEntryData => ({
  type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id, content, is_error }] },
})
const base = [
  call('create', 'TaskCreate', { subject: 'original' }),
  result('create', 'Task #42 created successfully'),
  call('todos', 'mcp__user-tools__TodoWrite', { todos: [{ content: 'todo', status: 'pending' }] }),
]
const tab = 'task-window'
function show(rows: JsonlEntryData[], from = 0, id = tab) {
  activeTabId.value = id
  bumpStructureVersion(id, from)
  jsonlEntriesByTab.value = new Map([[id, rows]])
}

it.each(['chat', 'tools'])('keeps an earlier rejection across %s replay batches until corrected', mode => {
  const id = 'early-' + mode
  const projected = (rows: JsonlEntryData[]) => mode === 'tools' ? projectTabTasks(id, rows) : rows
  const rows = projected([...base])
  show(rows, 0, id)
  const saved = activeTodos.value
  expect(saved?.items[0]?.content).toBe('todo')
  rows.push(...projected([result('late', 'denied', true)]))
  show(rows, Infinity, id)
  expect(activeTodos.value).toBe(saved)
  rows.push(...projected([call('late', 'TodoWrite', { todos: [] })]))
  show(rows, Infinity, id)
  expect(activeTodos.value?.items[0]?.content).toBe('todo')
  show(rows, 0, id)
  expect(activeTodos.value?.items[0]?.content).toBe('todo')
  rows.push(...projected([result('late', 'ok')]))
  show(rows, Infinity, id)
  expect(activeTodos.value).toBeNull()
})

it('restores an optimistic todo after a late successful receipt supersedes an error', () => {
  const rows = [...base, result('todos', 'failed', true)]
  show(rows)
  expect(activeTodos.value).toBeNull()
  show([...rows, result('todos', 'ok')], Infinity)
  expect(activeTodos.value?.items[0]?.content).toBe('todo')
  show([...rows, result('todos', 'ok')])
  expect(activeTodos.value?.items[0]?.content).toBe('todo')
})

it('rolls back a denied todo without scanning unrelated history again', () => {
  let reads = 0
  const unrelated = { type: 'assistant', get message() { reads++; return { role: 'assistant', content: 'text' } } }
  const next = call('next', 'TodoWrite', { todos: [{ content: 'other', status: 'pending' }] })
  const rows = [...base, unrelated, next]
  show(rows)
  expect(activeTodos.value?.items[0]?.content).toBe('other')
  reads = 0
  show([...rows, result('next', 'denied', true)], Infinity)
  expect(activeTodos.value?.items[0]?.content).toBe('todo')
  expect(reads).toBe(0)
})

it('keeps confirmed ids and failed edits after a large unrelated tool result', () => {
  show([...base, call('edit', 'TaskUpdate', { taskId: '42', status: 'deleted' }),
    result('edit', 'denied', true), result('large', 'x'.repeat(24_000_001))])
  expect(activePlan.value?.tasks).toMatchObject([{ id: '42', subject: 'original' }])
})

it('never materializes unrelated tool output while computing a plan', () => {
  const image: ContentBlock = { type: 'image', get source(): never { throw Error('read image') } }
  show([...base, result('image', [image])])
  expect(activePlan.value?.tasks[0]?.id).toBe('42')
})

it('keeps snapshots stable on text frames, other tabs and unrelated appends', () => {
  show(base)
  const plan = activePlan.value, todos = activeTodos.value
  const frame = [...base, { type: 'assistant', message: { role: 'assistant', content: 'text' } }]
  show(frame, Infinity)
  expect(activePlan.value).toBe(plan)
  expect(activeTodos.value).toBe(todos)
  jsonlEntriesByTab.value = new Map([[tab, frame.slice()], ['background', base]])
  expect(activePlan.value).toBe(plan)
  expect(activeTodos.value).toBe(todos)
  show([...frame, result('other', 'denied', true)], Infinity)
  expect(activePlan.value).toBe(plan)
  expect(activeTodos.value).toBe(todos)
})

it('shares untouched tasks and isolates edits, deletion and rollback across snapshots', () => {
  const start = [...base,
    call('b', 'TaskCreate', { subject: 'second', metadata: { x: 1, y: 2 } }),
    result('b', 'Task #43 created successfully'),
    call('c', 'TaskCreate', { subject: 'last' }), result('c', 'Task #44 created successfully')]
  show(start)
  const before = activePlan.value!
  const edits = [...start,
    call('del', 'TaskUpdate', { taskId: 42, status: 'deleted' }),
    call('md', 'TaskUpdate', { taskId: '43', metadata: { x: null } }),
    call('done', 'TaskUpdate', { taskId: '43', status: 'completed' })]
  show(edits, Infinity)
  const after = activePlan.value!
  expect(after.tasks[1]).toBe(before.tasks[2])
  expect(before.tasks[1]).toMatchObject({ status: 'pending', metadata: { x: 1, y: 2 } })
  expect(after.tasks[0]?.metadata).toEqual({ y: 2 })
  expect(after.completed).toBe(1)
  const confirmed = [...edits, result('done', 'ok')]
  show(confirmed, Infinity)
  expect(activePlan.value).toBe(after)
  show([...confirmed, result('del', 'denied', true), result('done', 'denied', true)], Infinity)
  expect(activePlan.value?.total).toBe(3)
  expect(activePlan.value?.completed).toBe(0)
  expect(after.tasks[0]?.status).toBe('completed')
  show([...confirmed, result('done', 'denied', true), result('done', 'ok')], confirmed.length)
  expect(activePlan.value?.completed).toBe(1)
})

it('handles late confirmations, updates, refusals and replacements at a stable length', () => {
  show([base[0]!])
  expect(activePlan.value?.tasks[0]?.id).toBe('live-1')
  show(base, Infinity)
  expect(activePlan.value?.tasks[0]?.id).toBe('42')
  const initial = activeTodos.value
  const updated = [...base, call('edit', 'TaskUpdate', { taskId: '42', status: 'completed' })]
  show(updated, Infinity)
  expect(activePlan.value?.completed).toBe(1)
  expect(activeTodos.value).toBe(initial)
  show([...updated, result('edit', 'denied', true), result('todos', 'denied', true)], Infinity)
  expect(activePlan.value?.completed).toBe(0)
  expect(activeTodos.value).toBeNull()
  show([...updated, result('edit', 'ok'), result('todos', 'ok')], updated.length)
  expect(activePlan.value?.completed).toBe(1)
  expect(activeTodos.value?.total).toBe(1)
})

it('does not reuse a previous session after trim, close, or tab switch', () => {
  show(base)
  expect(activePlan.value?.total).toBe(1)
  show(base.slice(2))
  expect(activePlan.value).toBeNull()
  expect(activeTodos.value?.total).toBe(1)
  forgetStructure(tab)
  show([call('next', 'TaskCreate', { subject: 'fresh' })], Infinity)
  expect(activeTodos.value).toBeNull()
  expect(activePlan.value?.tasks[0]?.subject).toBe('fresh')
  show(base, Infinity, 'other')
  expect(activePlan.value?.tasks[0]?.subject).toBe('original')
})

it('pairs an early confirmation and the latest result inside a combined response', () => {
  const early = result('create', 'Task #17 created successfully')
  show([early])
  expect(activePlan.value).toBeNull()
  show([early, base[0]!], Infinity)
  expect(activePlan.value?.tasks[0]?.id).toBe('17')
  const mixed: JsonlEntryData = { type: 'user', message: { role: 'user', content: [
    { type: 'tool_result', tool_use_id: 'create', is_error: true },
    { type: 'tool_result', tool_use_id: 'create', content: 'Task #31 created successfully' },
    { type: 'tool_result', tool_use_id: 'other', content: 'Task #18 created successfully' },
  ] } }
  show([early, base[0]!, mixed], Infinity)
  expect(activePlan.value?.tasks[0]?.id).toBe('31')
})
