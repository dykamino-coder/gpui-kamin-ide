import type { JsonlEntryData } from '../../types/jsonl'
import { isTaskStatus, parseMcpTaskNotification, taskNotificationContent, type TaskStatus } from '@kamin/bridge-contracts/task-notification'

export interface TaskNotification {
  summary: string
  status: TaskStatus
  tool?: string
  taskId: string
  result?: string
  fields: Array<[string, string]>
}

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (entity, name: string) => {
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
    if (name[0] !== '#') return named[name.toLowerCase()] ?? entity
    const hex = name[1].toLowerCase() === 'x'
    const point = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10)
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff)
      ? String.fromCodePoint(point) : entity
  })
}

/** A hook that wakes the chat: its notice for the reader and its text for the model. */
export function parseHookWake(text: string): { summary: string; text: string } | null {
  const [, summary, said] = /^\s*<task-notification>\s*<summary>([^<]*)<\/summary>\s*<\/task-notification>\s*<system-reminder>([\s\S]*)<\/system-reminder>\s*$/.exec(text) ?? []
  return summary !== undefined && said !== undefined ? { summary: decode(summary).trim(), text: said.trim() } : null
}

/** CLI использует XML-обёртку, но result содержит буквальный код с < и >.
 *  Разбираем только поля верхнего уровня, никогда не интерпретируем вывод как HTML. */
export function parseTaskNotification(text: string): TaskNotification | null {
  const plain = parseMcpTaskNotification(text)
  if (plain) return { ...plain, summary: text, fields: [] }
  const root = /^\s*<task-notification>([\s\S]*)<\/task-notification>\s*$/.exec(text)
  if (!root) return null
  const values = new Map<string, string>()
  let rest = root[1].trim()
  const allowed = new Set(['task-id', 'status', 'summary', 'result', 'output-file', 'tool-use-id', 'usage'])
  while (rest) {
    const field = /^<([a-z][\w-]*)>([\s\S]*?)<\/\1>/.exec(rest)
    if (!field || !allowed.has(field[1]) || values.has(field[1])) return null
    const raw = field[2].replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1')
    values.set(field[1], field[2].startsWith('<![CDATA[') ? raw : decode(raw))
    rest = rest.slice(field[0].length).trim()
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

/** Отдельная служебная запись, включая неизвестный/повреждённый payload.
 *  Смешанный текст пользователя сохраняет обычную карточку и границу хода. */
export function taskNotificationText(entry: JsonlEntryData): string | null {
  const content = entry.type === 'attachment' && entry.attachment?.type === 'queued_command'
    ? entry.attachment.prompt : entry.type === 'system' ? entry.content
      : entry.type === 'user' ? entry.message?.content : undefined
  return taskNotificationContent(content)
}
