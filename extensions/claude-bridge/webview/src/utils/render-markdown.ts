// Markdown of the chat. An answer that is being written grows at its end, so
// only its last blocks are parsed again (GrowingMarkdown): every new line used
// to parse, highlight and draw the whole answer.
import { Lexer, type Token } from 'marked'
import '../theme/components/markdown.css'
import { isBrowserHost } from '../lib/webview-api'
import { timedMarkdown } from '../lib/chat-perf'
import { codeHtml, escapeHtml } from './markdown-html'
import { markdownParser } from './markdown-parser'
import { cacheGet, cacheSet } from './render-markdown-cache'

/** Longer than any answer; a file this big is shown as the text it is. */
const MAX_PARSED_CHARS = 1_000_000

export interface MarkdownOptions {
  /** Links to files of the project open in the editor (the chat). */
  workspaceLinks?: boolean
  /** The text is a file: its YAML header is not part of what is shown. */
  document?: boolean
}

// NUL never reaches the page.
const normalized = (md: string): string => md.replace(/\r\n?/g, '\n').replace(/\0/g, '\uFFFD')
const plain = (text: string): string => `<p style="white-space:pre-wrap">${escapeHtml(text)}</p>`

const linksFiles = (options: MarkdownOptions): boolean => options.workspaceLinks === true && !isBrowserHost()
const cacheKey = (md: string, options: MarkdownOptions): string =>
  `${linksFiles(options) ? 'chat' : options.document ? 'file' : 'text'}:${md}`

/** `renderMarkdown` of this text costs nothing now. */
export const markdownReady = (md: string, options: MarkdownOptions = {}): boolean => cacheGet(cacheKey(md, options)) !== undefined

export function renderMarkdown(md: string, options: MarkdownOptions = {}): string {
  const workspaceLinks = linksFiles(options)
  const key = cacheKey(md, options)
  const cached = cacheGet(key)
  if (cached !== undefined) return cached
  let text = normalized(md)
  if (options.document) text = text.replace(/^---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n|$)/, '')
  const html = timedMarkdown(() => parsed(text, workspaceLinks))
  cacheSet(key, html)
  return html
}

function parsed(text: string, workspaceLinks: boolean): string {
  if (text.length > MAX_PARSED_CHARS) return plain(text)
  try {
    return markdownParser(workspaceLinks).parse(text, { async: false })
  } catch (error) {
    // A text the parser cannot take is still the answer.
    console.error('[bridge] Markdown shown as text:', error)
    return plain(text)
  }
}

/** One answer while it is being written. */
export class GrowingMarkdown {
  /** Blocks nothing written later can change, and the text they were made of. */
  private done: string[] = []
  private settled = ''

  /** The blocks of `md`, in order; a finished block is the same string every time. */
  render(md: string, options: MarkdownOptions = {}): string[] {
    const text = normalized(md)
    if (!text.startsWith(this.settled)) {
      this.done = []
      this.settled = ''
    }
    const workspaceLinks = linksFiles(options)
    return timedMarkdown(() => this.grow(text.slice(this.settled.length), workspaceLinks))
  }

  private grow(rest: string, workspaceLinks: boolean): string[] {
    let blocks: Token[]
    try {
      const lexer = new Lexer(markdownParser(workspaceLinks).defaults)
      blocks = lexer.blockTokens(visibleTail(rest), [])
    } catch {
      return [...this.done, plain(rest)]
    }
    const open: string[] = []
    // The last block still grows, and the one before it can: a line under a
    // list or a table may belong to it.
    // A blank line isn't a block of its own. In "1. one\n\n2" the
    // number can still become the next item of the very same list.
    let last = blocks.length - 1
    while (last >= 0 && blocks[last]!.type === 'space') last--
    let previous = last - 1
    while (previous >= 0 && blocks[previous]!.type === 'space') previous--
    for (const [i, token] of blocks.entries()) {
      if (i === blocks.length - 1 && blocks[previous]?.type === 'list' && /^ {0,3}\d{1,9}$/.test(token.raw)) break
      const fence = isOpenFence(token)
      const html = token.type === 'space' ? '' : fence
        ? codeHtml(token.text as string, token.lang as string, true)
        : parsed(token.raw, workspaceLinks)
      // A closed fence followed by a new block cannot be extended by it.
      // Reuse its highlighted HTML even while the very next list grows.
      if (i < previous || (i < last && token.type === 'code' && !fence)) {
        this.settled += token.raw
        if (html) this.done.push(html)
      } else if (html) open.push(html)
    }
    return [...this.done, ...open]
  }
}

// Wait for the rest of an opening or closing fence before giving it a
// line. Do this before lexing so fences nested in a list behave the same.
// A literal prefix is restored with the next character or on completion.
function visibleTail(text: string): string {
  const start = text.lastIndexOf('\n') + 1
  const line = text.slice(start)
  if (/^[ \t]*(?:`{1,2}|~{1,2})?$/.test(line)) return text.slice(0, start)
  // The first star of a bold item would start a nested empty list.
  return /^[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]+\*$/.test(line) ? text.slice(0, -1) : text
}

/** A code block whose closing line is not written yet: highlighted once, when it is whole. */
function isOpenFence(token: Token): token is Token & { type: 'code' } {
  return token.type === 'code' && token.codeBlockStyle !== 'indented' && !/\n {0,3}(?:`{3,}|~{3,})[ \t]*\n*$/.test(token.raw)
}