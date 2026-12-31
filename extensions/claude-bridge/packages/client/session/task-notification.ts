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

export interface TaskNotification {
  summary: string
  status: TaskStatus
  tool?: string
  taskId: string
  result?: string | undefined
  fields: Array<[string, string]>
}

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (entity, name: string) => {
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
    if (name[0] !== '#') return named[name.toLowerCase()] ?? entity
    const hex = name[1]!.toLowerCase() === 'x'
    const point = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10)
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff)
      ? String.fromCodePoint(point) : entity
  })
}

/** What the Claude CLI and the Bridge submit for a hook that wakes the chat: a
 *  notice for the reader, then its text for the model. */
export function parseHookWake(text: string): { summary: string; text: string } | null {
  const [, summary, said] = /^\s*<task-notification>\s*<summary>([^<]*)<\/summary>\s*<\/task-notification>\s*<system-reminder>([\s\S]*)<\/system-reminder>\s*$/.exec(text) ?? []
  return summary !== undefined && said !== undefined ? { summary: decode(summary).trim(), text: said.trim() } : null
}

/** The CLI wraps it in XML, but the result holds code with < and > as written:
 *  only the top fields are read, and the output is never taken for markup. */
export function parseTaskNotification(text: string): TaskNotification | null {
  const plain = parseMcpTaskNotification(text)
  if (plain) return { ...plain, summary: text, fields: [] }
  const root = /^\s*<task-notification>([\s\S]*)<\/task-notification>\s*$/.exec(text)
  if (!root) return null
  const values = new Map<string, string>()
  let rest = root[1]!.trim()
  const allowed = new Set(['task-id', 'status', 'summary', 'result', 'output-file', 'tool-use-id', 'usage'])
  while (rest) {
    const field = /^<([a-z][\w-]*)>([\s\S]*?)<\/\1>/.exec(rest)
    if (!field) return null
    const [whole, name, value] = field as unknown as [string, string, string]
    if (!allowed.has(name) || values.has(name)) return null
    const raw = value.replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1')
    values.set(name, value.startsWith('<![CDATA[') ? raw : decode(raw))
    rest = rest.slice(whole.length).trim()
  }
  const status = values.get('status')?.trim()
  if (!isTaskStatus(status)) return null
  const taskId = values.get('task-id')?.trim()
  if (!taskId) return null
  // The runtime's summary names the tool ("MCP task <id> (user-tools/PowerShell) cancelled.").
  const tool = parseMcpTaskNotification(values.get('summary') ?? '')?.tool
  return {
    summary: values.get('summary')?.trim() || `Task ${status}`,
    status, taskId, result: values.get('result'),
    ...(tool ? { tool } : {}),
    fields: [...values].filter(([key]) => !['summary', 'status', 'task-id', 'result'].includes(key)),
  }
}

/** Only a standalone runtime envelope is service text; mixed human text is not. */
export function taskNotificationContent(content: unknown): string | null {
  if (Array.isArray(content) && content.some(b => b?.type !== 'text')) return null
  const text = typeof content === 'string' ? content : Array.isArray(content)
    ? content.map(b => b.text || '').join('\n') : ''
  const clean = text.replace(/\x1b\[[0-9;]*m/g, '').trim()
  if (clean.startsWith('MCP task ')) return parseMcpTaskNotification(clean) ? clean : null
  if (!clean.startsWith('<task-notification>')) return null
  if (parseHookWake(clean)) return clean
  return !clean.includes('</task-notification>') || clean.endsWith('</task-notification>') ? clean : null
}

/** The text of a record that is a notice, an unknown or damaged one included.
 *  Text of a person mixed with one stays a message and begins a turn. */
export function taskNotificationText(entry: {
  type?: string; content?: unknown; message?: { content?: unknown }
  attachment?: { type?: string; prompt?: unknown } | null
}): string | null {
  const content = entry.type === 'attachment' && entry.attachment?.type === 'queued_command'
    ? entry.attachment.prompt : entry.type === 'system' ? entry.content
      : entry.type === 'user' ? entry.message?.content : undefined
  return taskNotificationContent(content)
}
