import type { TodoItem } from './todos'

export { parseTodos, todoCounts, type TodoItem, type TodoStatus } from '@kamin/bridge-client/transcript'

export function serializeTodos(items: TodoItem[]): string | undefined {
  return items.length ? JSON.stringify(items, null, 2) : undefined
}
