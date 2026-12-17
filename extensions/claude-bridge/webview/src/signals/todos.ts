import { taskWindow } from './task-window'
import { parseTodos, todoCounts, type TodoItem } from '@kamin/bridge-contracts/todo-view'
export type { TodoItem, TodoStatus } from '@kamin/bridge-contracts/todo-view'

export interface TodoSnapshot {
  items: TodoItem[]
  total: number
  completed: number
  inProgress: number
  allDone: boolean
  updatedAt?: string
}

export const activeTodos = taskWindow<TodoSnapshot>('todos', ({ calls, result }) => {
  for (let i = calls.length - 1; i >= 0; i--) {
    const { block, timestamp } = calls[i]!
    if (result(block.id)?.is_error) continue
    const items = parseTodos(block.input?.todos)
    if (typeof items === 'string') continue
    if (!items.length) return null
    const { completed, inProgress } = todoCounts(items)
    return { items, total: items.length, completed, inProgress, allDone: completed === items.length, updatedAt: timestamp }
  }
  return null
})
