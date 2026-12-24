export function isAgentTerminal(status: unknown): status is 'completed' | 'failed' | 'stopped' {
  return status === 'completed' || status === 'failed' || status === 'stopped'
}

// Keep each id and status inside one envelope, even in a truncated batch.
export function* agentNotices(text: string) {
  for (const part of text.split('<task-notification>').slice(1)) {
    const end = part.indexOf('</task-notification>')
    if (end < 0) continue
    const body = part.slice(0, end)
    const child = body.match(/<task-id>([\w-]{1,256})<\/task-id>/)?.[1]
    const status = body.match(/<status>(\w+)<\/status>/)?.[1]
    if (child && isAgentTerminal(status)) yield { child, status }
  }
}

/** Claude appends transcript metadata after the answer. Only a launch
 * receipt may rename the child or announce a background task. */
export function agentReceipt(content: unknown) {
  const parts = typeof content === 'string' ? [content] : Array.isArray(content) ? content : []
  let background = false
  let teammate = false
  let name: string | undefined
  let teammateId: string | undefined
  let started = false
  let fileId: string | undefined
  for (const part of parts) {
    const text = typeof part === 'string' ? part : part?.text
    if (typeof text !== 'string' || !text) continue
    if (!started && text.trimStart()) {
      started = true
      background = /^\s*Async agent launched\b/i.test(text)
      teammate = /^\s*Spawned successfully\b/i.test(text)
    }
    if (background || teammate) name ??= /^name:[ \t]*(\S+)/m.exec(text)?.[1]
    if (teammate) teammateId ??= /^agent_id:[ \t]*(\S+)/m.exec(text)?.[1]
    const offset = text.lastIndexOf('agentId:')
    if (offset >= 0 && (offset === 0 || !/\w/.test(text.charAt(offset - 1)))) {
      const id = /^agentId:\s*([A-Za-z0-9_-]{1,256})(?![A-Za-z0-9_-])/.exec(text.slice(offset))?.[1]
      if (id) fileId = id
    }
  }
  return { background, teammate, name, teammateId, fileId }
}
