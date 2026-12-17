/** Display text for failed tools; transport/session identifiers never form a heading. */
interface FailedTool {
  toolName: string
  input?: Record<string, unknown>
  status: string
  result?: unknown
}

/** Display-only cleanup also handles truncated CLI paste wrappers. */
export function noticeText(text: string): string {
  return text.replace(/<\/?pasted_content\b[^>]*(?:>|$)/gi, '').trim()
}

function firstLine(text: string): string {
  return noticeText(text).split(/\r?\n/).map(line => line.trim()).find(Boolean) ?? ''
}

export function failedToolNotice(call: FailedTool): { title: string; message: string } {
  const command = ['command', 'script', 'code', 'file_path', 'query', 'url']
    .map(key => call.input?.[key]).find(value => typeof value === 'string' && noticeText(value))
  const cleanCommand = typeof command === 'string' ? noticeText(command) : ''
  const title = [noticeText(call.toolName), firstLine(cleanCommand).slice(0, 160)].filter(Boolean).join(' — ')
  const result = call.result
  const object = result && typeof result === 'object'
    ? result as { content?: Array<{ text?: string }>; exitCode?: number; stderr?: string }
    : undefined
  const full = noticeText(typeof result === 'string' ? result
    : object?.content?.map(part => part.text).filter(Boolean).join('\n') ?? '')
  const exit = typeof object?.exitCode === 'number' ? `Exit code ${object.exitCode}`
    : full.match(/\bExit code\s+-?\d+/i)?.[0]
  const error = firstLine(object?.stderr ?? full.replace(/^\s*Exit code\s+-?\d+\s*\r?\n?/i, ''))
  const summary = [exit, error].filter(Boolean).join(': ')
    || (call.status === 'denied' ? 'Tool execution denied' : 'Tool execution failed')
  // The shell clamps the preview; Details opens this complete diagnostic in Logs.
  const stderr = noticeText(object?.stderr ?? '')
  const details = [cleanCommand && `Command:\n${cleanCommand}`, full,
    stderr && !full.includes(stderr) ? stderr : ''].filter(Boolean).join('\n\n')
  return { title: title || 'Tool', message: details && details !== summary ? `${summary}\n\n${details}` : summary }
}
