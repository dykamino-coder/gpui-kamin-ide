import { TODO_STATUSES } from './client-tools.js'

export const TODO_ID = /^[a-zA-Z0-9._-]{1,128}$/

export type TodoStatus = (typeof TODO_STATUSES)[number]
export interface TodoItem {
  content: string
  status: TodoStatus
  activeForm?: string
  taskId?: string
}

/** Replacement is atomic. Neither the panels nor the client should accept a
 * partial list that the tool would have rejected. */
export function parseTodos(input: unknown): TodoItem[] | string {
  if (!Array.isArray(input)) return 'todos must be an array'
  const seen = new Set<string>()
  const items: TodoItem[] = []
  for (const [index, value] of input.entries()) {
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      typeof value.content !== 'string' ||
      !TODO_STATUSES.includes(value.status) ||
      (value.activeForm !== undefined && typeof value.activeForm !== 'string')
    ) {
      return `Invalid todos[${index}]: expected content, status (${TODO_STATUSES.join(', ')}) and optional activeForm`
    }
    const { taskId } = value
    if (taskId !== undefined) {
      if (typeof taskId !== 'string' || !TODO_ID.test(taskId) || seen.has(taskId))
        return `Invalid todos[${index}].taskId: expected a unique ID of 1–128 letters, digits, dots, underscores or hyphens`
      seen.add(taskId)
    }
    items.push({
      ...(taskId === undefined ? {} : { taskId }),
      content: value.content,
      status: value.status,
      activeForm: value.activeForm,
    })
  }
  return items
}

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
