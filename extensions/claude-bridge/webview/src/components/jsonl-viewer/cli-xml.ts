// Компиляция RegExp на каждый вызов гонялась ×16 на рендер CliXmlContent
// (аудит #70 B6); имён тегов — фиксированная горстка, кэшируем по имени.
const extractTagCache = new Map<string, RegExp>()

export function extractTag(text: string, tagName: string): string | null {
  let re = extractTagCache.get(tagName)
  if (!re) {
    re = new RegExp(`<${tagName}>([\\s\\S]*?)</${tagName}>`, 'i')
    extractTagCache.set(tagName, re)
  }
  const m = text.match(re)
  return m ? m[1].trim() : null
}

export function hasCliXmlTags(text: string): boolean {
  return /<(?:command-name|command-args|command-message|local-command-caveat|local-command-stdout|local-command-stderr|system-reminder|claude-mem-context|claude_background_info|fast_mode_info|env|task-notification|user_message|environment[_-]details|antml:thinking|error-details|bash-input|bash-stdout|bash-stderr|system-note|plugin-monitor-notification|teammate-message|agent-message|cross-session-message)[\s>]/i.test(text)
}

export function extractTeammateMessages(text: string): Array<{ id: string; color?: string; body: string; parsed?: any }> {
  const results: Array<{ id: string; color?: string; body: string; parsed?: any }> = []
  const re = /<(teammate-message|agent-message|cross-session-message)(\s[^>]*)?>([\s\S]*?)<\/\1>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const body = m[3].trim()
    let parsed: any = undefined
    try {
      const obj = JSON.parse(body)
      if (obj && typeof obj === 'object' && obj.type) parsed = obj
    } catch { /* not JSON */ }
    const attr = (name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(m![2] ?? '')?.[1]
    results.push({ id: attr('teammate_id') || attr('from-name') || attr('from') || 'agent', color: attr('color') || undefined, body, parsed })
  }
  return results
}
