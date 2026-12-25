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
