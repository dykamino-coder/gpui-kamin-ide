import type { TodoItem } from '../../server/src/shared/todos'

export { parseTodos, type TodoItem, type TodoStatus } from '../../server/src/shared/todos'

export function todoCounts(items: readonly TodoItem[]) {
  let completed = 0
  let inProgress = 0
  for (const item of items) {
    if (item.status === 'completed') completed++
    else if (item.status === 'in_progress') inProgress++
  }
  return { completed, inProgress }
}

export function serializeTodos(items: TodoItem[]): string | undefined {
  return items.length ? JSON.stringify(items, null, 2) : undefined
}
