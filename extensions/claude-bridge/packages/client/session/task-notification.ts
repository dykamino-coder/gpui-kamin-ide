/** Task statuses with their own presentation. A status outside the list is
 *  still carried as written and shown as text; it never makes the notice raw. */
export const TASK_STATUSES = ['completed', 'failed', 'stopped', 'running', 'cancelled'] as const
export type KnownTaskStatus = (typeof TASK_STATUSES)[number]
export type TaskStatus = KnownTaskStatus | (string & {})
/** One lowercase word: the shape every runtime status has. */
export const TASK_STATUS_WORD = '[a-z][a-z_-]{0,31}'
const STATUS = new RegExp(`^${TASK_STATUS_WORD}$`)

export function isTaskStatus(value: string | undefined): value is TaskStatus {
  return !!value && STATUS.test(value)
}
export function isKnownTaskStatus(value: string): value is KnownTaskStatus {
  return (TASK_STATUSES as readonly string[]).includes(value)
}

const MCP_TASK = new RegExp(`^MCP task ([\\w-]+) \\(([^()\\r\\n]+)\\) (${TASK_STATUS_WORD})\\.$`)

/** Engine-independent notification produced by the MCP task runtime. */
export function parseMcpTaskNotification(text: string): {
  taskId: string; tool: string; status: TaskStatus
} | null {
  const match = MCP_TASK.exec(text.trim())
  return match ? { taskId: match[1]!, tool: match[2]!.split('/').at(-1)!, status: match[3]! } : null
}

/** What the Claude CLI and the Bridge submit for a hook that wakes the chat: a
 *  notice for the reader, then its text for the model. */
const HOOK_WAKE = /^<task-notification>\s*<summary>[^<]*<\/summary>\s*<\/task-notification>\s*<system-reminder>[\s\S]*<\/system-reminder>$/

/** Only a standalone runtime envelope is service text; mixed human text is not. */
export function taskNotificationContent(content: unknown): string | null {
  if (Array.isArray(content) && content.some(b => b?.type !== 'text')) return null
  const text = typeof content === 'string' ? content : Array.isArray(content)
    ? content.map(b => b.text || '').join('\n') : ''
  const clean = text.replace(/\x1b\[[0-9;]*m/g, '').trim()
  if (parseMcpTaskNotification(clean) || HOOK_WAKE.test(clean)) return clean
  return clean.startsWith('<task-notification>')
    && (!clean.includes('</task-notification>') || clean.endsWith('</task-notification>')) ? clean : null
}
