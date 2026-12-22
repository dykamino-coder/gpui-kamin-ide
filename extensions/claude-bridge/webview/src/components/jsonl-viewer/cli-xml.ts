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
  return /<(?:command-name|command-args|command-message|local-command-caveat|local-command-stdout|local-command-stderr|system-reminder|claude-mem-context|claude_background_info|fast_mode_info|env|task-notification|user_message|environment[_-]details|antml:thinking|error-details|teammate-message)[\s>]/i.test(text)
}

export function extractTeammateMessages(text: string): Array<{ id: string; color?: string; body: string; parsed?: any }> {
  const results: Array<{ id: string; color?: string; body: string; parsed?: any }> = []
  const re = /<teammate-message\s+teammate_id="([^"]*)"(?:\s+color="([^"]*)")?[^>]*>([\s\S]*?)<\/teammate-message>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const body = m[3].trim()
    let parsed: any = undefined
    try {
      const obj = JSON.parse(body)
      if (obj && typeof obj === 'object' && obj.type) parsed = obj
    } catch { /* not JSON */ }
    results.push({ id: m[1], color: m[2] || undefined, body, parsed })
  }
  return results
}
