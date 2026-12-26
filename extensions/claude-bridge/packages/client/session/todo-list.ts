// The list a model keeps with TodoWrite, as every engine and tool of Bridge reads it.
export const TODO_STATUSES = ['pending', 'in_progress', 'completed'] as const
export const TODO_ID = /^[a-zA-Z0-9._-]{1,128}$/

export type TodoStatus = (typeof TODO_STATUSES)[number]
export interface TodoItem {
  content: string
  status: TodoStatus
  activeForm?: string | undefined
  taskId?: string
}

/** Replacement is atomic. Neither the panels nor the client should accept a
 * partial list that the tool would have rejected: then the reason is returned. */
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

export function todoCounts(items: readonly { status: string }[]): { completed: number; inProgress: number } {
  let completed = 0
  let inProgress = 0
  for (const item of items) {
    if (item.status === 'completed') completed++
    else if (item.status === 'in_progress') inProgress++
  }
  return { completed, inProgress }
}
