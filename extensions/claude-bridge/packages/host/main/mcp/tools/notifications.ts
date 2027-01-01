// PushNotification — MCP tool that surfaces a desktop/in-app notification
// to the user via our existing toast pipeline. Routes through `spawnToast`
// so the focus-tracker decides whether to render in-window (when the main
// window is focused) or as a separate OS-level toast window (when it isn't).

import { spawnToast } from '../../notifications/toast-window'
import type { McpResult, ToolContext } from '../tool-registry'
import { errorResult, textResult } from '../tool-result'
import { parseTodos, serializeTodos } from '@kamin/bridge-contracts/todo-view'
import { plural } from '@kamin/bridge-contracts/number-format'

export async function pushNotification(
  input: Record<string, unknown>,
  context?: ToolContext,
): Promise<McpResult> {
  const message = typeof input.message === 'string' ? input.message : ''
  if (!message) {
    return errorResult('message is required')
  }
  if (!context?.tabId) {
    return errorResult('no active tab to attach the notification to')
  }
  const title = typeof input.title === 'string' && input.title ? input.title : 'Agent message'
  const sent = spawnToast({
    kind: 'finished',
    tabId: context.tabId,
    title,
    message,
    sticky: false,
  })
  return textResult(sent ? 'Notification sent.' : 'Notification skipped: background notifications are disabled.')
}

// Commit only after every item passes the same contract as tools/list.
// Store just the serialized response so a caller cannot mutate a saved list.
export async function todoWrite(input: Record<string, unknown>, context?: ToolContext): Promise<McpResult> {
  if (!Array.isArray(input.todos)) return errorResult('todos must be an array')
  if (!context?.todos) return errorResult('No active session for todos')
  const items = parseTodos(input.todos)
  if (typeof items === 'string') return errorResult(items)
  if (context.checkTaskChanges) {
    const before = context.todos.json
    const revision = context.todos.revision
    let previous
    try {
      previous = parseTodos(before === undefined ? [] : JSON.parse(before))
    } catch {
      return errorResult('Invalid previous TodoList')
    }
    if (typeof previous === 'string') return errorResult(previous)
    const known = new Map(previous.map(item => [item.taskId, item.status]))
    const completed: string[] = []
    const created: string[] = []
    for (const { taskId, status } of items) {
      if (!taskId) continue
      if (!known.has(taskId)) created.push(taskId)
      else if (status === 'completed' && known.get(taskId) !== 'completed') completed.push(taskId)
    }
    if (created.length || completed.length) {
      const reason = await context.checkTaskChanges(completed, created)
      if (reason) return errorResult(reason)
      if (context.signal?.aborted || context.todos.revision !== revision || context.todos.json !== before)
        return errorResult('TodoList changed during task check')
    }
  }
  const summary = items.map((item, i) => `${i + 1}. [${item.status}] ${item.content}`).join('\n')
  context.todos.json = serializeTodos(items)
  return textResult(`Todo list updated (${plural(items.length, 'item')}):\n${summary}`)
}

export async function todoList(_input: Record<string, unknown>, context?: ToolContext): Promise<McpResult> {
  if (!context?.todos) return errorResult('No active session for todos')
  return textResult(context.todos.json ?? 'No todos.')
}
