import type { Token } from 'marked'
import { unfinishedDriveLink } from './markdown-parser'

// Only the last, unfinished line can contain a partial delimiter. Keep the
// source intact: on divergence the next render shows the literal characters,
// and the final, non-streaming render always uses the complete source.
export function visibleTail(text: string, lex: (text: string) => Token[], workspaceLinks: boolean): string {
  const start = text.lastIndexOf('\n') + 1
  const line = text.slice(start)
  if (!line) return text
  const marker = line.replace(/^[ \t]*(?:>[ \t]*)*/, '')
  if (!marker || /^(?:`{1,2}|~{1,2}|-{1,2}|\*{1,2}|_{1,2})$/.test(marker)) return text.slice(0, start)
  // The first star of a bold item would start a nested empty list.
  if (/^(?:[-+*]|\d{1,9}[.)])[ \t]+\*$/.test(marker)) return text.slice(0, -1)

  // A three-tick line can still be the beginning of a longer close.
  // Let the block lexer remove list indentation and quotation prefixes.
  if (/^(?:`+|~+)$/.test(marker) && text.includes(marker + marker[0])) {
    const opener = openingFence(lastBlock(lex(text)))
    if (opener && opener.length > marker.length && opener.startsWith(marker)) return text.slice(0, start)
  }
  // A destination can wrap over many lines. Show just the label until
  // the link is complete, without synthesising a clickable partial URL.
  const dest = line.lastIndexOf('](')
  if (dest < 0 || line.includes('`', dest)) return text
  const label = line.lastIndexOf('[', dest)
  if (label < 0 || line[label - 1] === '\\') return text
  if (!pendingLink(line.slice(dest + 2).trimStart()) && !(workspaceLinks && unfinishedDriveLink(line.slice(label)))) return text
  if (lastBlock(lex(text))?.type === 'code') return text
  return text.slice(0, start + label) + line.slice(label + 1, dest)
}

// A bare destination ends at whitespace. Only a title or the closing
// parenthesis can follow it. Release ordinary prose at the first mismatch.
function pendingLink(value: string): boolean {
  const angle = value.startsWith('<')
  let depth = 0
  for (let i = angle ? 1 : 0; i < value.length; i++) {
    const ch = value[i]!
    if (ch === '\\') i++
    else if (ch === '<') return false
    else if (angle) {
      if (ch === '>') return pendingTitle(value.slice(i + 1))
    } else if (/\s/.test(ch)) return depth === 0 && pendingTitle(value.slice(i))
    else if (ch === '(') depth++
    else if (ch === ')' && --depth < 0) return false
  }
  return true
}

function pendingTitle(rest: string): boolean {
  if (!rest) return true
  if (!/^\s/.test(rest)) return false
  const title = rest.trimStart()
  if (!title) return true
  const quote = title[0]
  if (quote !== '"' && quote !== "'" && quote !== '(') return false
  const end = quote === '(' ? ')' : quote
  for (let i = 1; i < title.length; i++) {
    if (title[i] === '\\') i++
    else if (title[i] === end) return !title.slice(i + 1).trim()
  }
  return true
}

function lastBlock(tokens: Token[]): Token | undefined {
  let last = tokens.at(-1)
  while (last) {
    if (last.type === 'blockquote') last = last.tokens?.at(-1)
    else if (last.type === 'list') last = last.items.at(-1)?.tokens.at(-1)
    else return last
  }
}

function openingFence(token?: Token): string | undefined {
  if (token?.type === 'code') return /^ {0,3}(`{3,}|~{3,})/.exec(token.raw)?.[1]
}

/** Highlight only when a compatible closing delimiter has arrived. */
export function isOpenFence(token: Token): token is Token & { type: 'code' } {
  const opener = openingFence(token)
  if (!opener) return false
  const closer = /\n {0,3}(`{3,}|~{3,})[ \t]*\n*$/.exec(token.raw)?.[1]
  return !closer?.startsWith(opener)
}
