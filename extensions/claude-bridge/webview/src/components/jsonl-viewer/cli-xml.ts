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

export { hasCliXmlTags } from '@kamin/bridge-client/transcript'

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
