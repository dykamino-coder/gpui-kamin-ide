/** Engine-independent notification produced by the MCP task runtime. */
export function parseMcpTaskNotification(text: string): {
  taskId: string; tool: string; status: 'completed' | 'failed' | 'stopped' | 'running'
} | null {
  const match = /^MCP task ([\w-]+) \(([^()\r\n]+)\) (completed|failed|stopped|running)\.$/.exec(text.trim())
  return match ? { taskId: match[1]!, tool: match[2]!.split('/').at(-1)!,
    status: match[3] as 'completed' | 'failed' | 'stopped' | 'running' } : null
}

/** Only a standalone runtime envelope is service text; mixed human text is not. */
export function taskNotificationContent(content: unknown): string | null {
  if (Array.isArray(content) && content.some(b => b?.type !== 'text')) return null
  const text = typeof content === 'string' ? content : Array.isArray(content)
    ? content.map(b => b.text || '').join('\n') : ''
  const clean = text.replace(/\x1b\[[0-9;]*m/g, '').trim()
  if (parseMcpTaskNotification(clean)) return clean
  return clean.startsWith('<task-notification>')
    && (!clean.includes('</task-notification>') || clean.endsWith('</task-notification>')) ? clean : null
}
