import { setImmediate } from 'node:timers/promises'
import type TurndownService from 'turndown'

// An unfinished script or style consumes the rest of the document. Matching
// through EOF avoids searching the same suffix once for every opening tag.
function article(source: string): string {
  let html = source.replace(/<(script|style|noscript)(?=[\s/>])[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
  const main = /<main(?=[\s>])[^<>]*>/i.exec(html)
  if (main) {
    const start = main.index + main[0].length
    const close = /<\/main\s*>/ig
    close.lastIndex = start
    const end = close.exec(html)?.index
    if (end !== undefined && end - start > 200) {
      const body = html.slice(start, end)
      if (body.trim().length > 200) html = body
    }
  }

  // Skip complete navigation regions, including nested menus. Keep an
  // unmatched opening tag rather than losing a malformed page's article.
  let output = ''
  let cursor = 0
  let start = 0
  let depth = 0
  let region = ''
  for (const tag of html.matchAll(/<(\/?)(nav|footer|aside)(?=[\s>])[^<>]*>/gi)) {
    const name = tag[2]!.toLowerCase()
    if (!depth && !tag[1]) { region = name; start = tag.index }
    if (name !== region) continue
    if (!tag[1]) depth++
    else if (depth && --depth === 0) {
      output += html.slice(cursor, start)
      cursor = tag.index + tag[0].length
    }
  }
  return output + html.slice(cursor)
}

const entities: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ',
}

// A bounded fallback for pathological nesting or a failed DOM conversion.
function plainText(html: string): string {
  return html.replace(/<[^<>]*>/g, tag => /^<\/?(?:p|div|br|hr|h[1-6]|li|tr|blockquote|pre|section|article)\b/i.test(tag) ? '\n' : '')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, name: string) => entities[name]!)
    .replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
}

const grouped = new Set(['pre', 'blockquote', 'ul', 'ol', 'table', 'a', 'code'])
const breaks = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'article', 'ul', 'ol', 'pre', 'table', 'blockquote'])
const empty = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'])

// Split on block boundaries outside lists, code blocks and tables. Do not
// build a DOM proportional to a multi-megabyte response for one large block.
function* blocks(html: string) {
  let start = 0
  let depth = 0
  let group = 0
  let dense = false
  let tags = 0
  for (const tag of html.matchAll(/<(\/?)([a-z][\w:-]*)(?=[\s/>])[^<>]*>/gi)) {
    const name = tag[2]!.toLowerCase()
    const end = tag.index + tag[0].length
    const delta = tag[1] ? -1 : empty.has(name) || tag[0].endsWith('/>') ? 0 : 1
    depth = Math.max(0, depth + delta)
    if (grouped.has(name)) group = Math.max(0, group + delta)
    if (++tags > 8192 || depth > 128) dense = true
    if (!tag[1] || group || !breaks.has(name) || end - start < 24 * 1024) continue
    yield { value: html.slice(start, end), dense }
    start = end
    dense = false
    tags = 0
  }
  if (start < html.length) yield { value: html.slice(start), dense }
}

export async function convertHtml(source: string, signal?: AbortSignal, maxBytes = Infinity): Promise<string> {
  signal?.throwIfAborted()
  let turndown: TurndownService | undefined
  let result = ''
  let bytes = 0
  let first = true
  for (const { value, dense } of blocks(article(source))) {
    if (!first) await setImmediate()
    first = false
    signal?.throwIfAborted()
    let text: string
    try {
      if (dense || value.length > 256 * 1024) {
        text = plainText(value)
      } else {
        if (!turndown) {
          const { default: Markdown } = await import('turndown')
          signal?.throwIfAborted()
          turndown = new Markdown({ headingStyle: 'atx', codeBlockStyle: 'fenced' })
        }
        text = turndown.turndown(value)
      }
    } catch {
      signal?.throwIfAborted()
      text = plainText(value)
    }
    if (!text) continue
    if (result) { result += '\n\n'; bytes += 2 }
    result += text
    bytes += Buffer.byteLength(text)
    // The caller performs the final UTF-8-safe cut and adds the truncation marker.
    if (bytes > maxBytes) break
  }
  return result
}
