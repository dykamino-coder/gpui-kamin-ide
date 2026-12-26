// The todo list of a chat: the newest TodoWrite its tool accepted.
import { parseTodos, todoCounts, type TodoItem } from '../../session/todo-list.js'
import { TaskReader, type TaskCalls } from './task-reader.js'

export interface TodoSnapshot {
  items: TodoItem[]
  total: number
  completed: number
  inProgress: number
  allDone: boolean
  updatedAt?: string | undefined
}

function build({ calls, result }: TaskCalls<TodoSnapshot>): TodoSnapshot | null {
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
}

/** Reads the todo list of one chat. */
export function createTodoReader(): TaskReader<TodoSnapshot> {
  return new TaskReader('todos', build)
}
