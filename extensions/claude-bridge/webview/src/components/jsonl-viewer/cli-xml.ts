// Each render of CliXmlContent asks for about 16 expressions. There are only a
// few tag names, so each RegExp is compiled once and kept by name.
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

const TAGS = 'command-name|command-args|command-message|local-command-caveat|local-command-stdout|local-command-stderr|system-reminder|claude-mem-context|claude_background_info|fast_mode_info|env|task-notification|user_message|environment[_-]details|antml:thinking|error-details|bash-input|bash-stdout|bash-stderr|system-note|plugin-monitor-notification|teammate-message|agent-message|cross-session-message'
const OPENING = new RegExp(`^\\s*<(?:${TAGS})[\\s>]`, 'i')
const ELEMENT = new RegExp(`<(${TAGS})(?:\\s[^>]*)?>[\\s\\S]*?</\\1>`, 'gi')

/** A text that is the CLI's own markup and nothing else. A question, a file or
 *  a command output that contains such a tag is text: drawn as markup, it would
 *  show the tag's content and lose every other word. */
export function hasCliXmlTags(text: string): boolean {
  return OPENING.test(text) && !text.replace(ELEMENT, '').trim()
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
