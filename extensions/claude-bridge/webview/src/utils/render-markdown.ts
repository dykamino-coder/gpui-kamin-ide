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
      blocks = lexer.blockTokens(rest, [])
    } catch {
      return [...this.done, plain(rest)]
    }
    const open: string[] = []
    // The last block still grows, and the one before it can: a line under a
    // list or a table may belong to it.
    let last = blocks.length - 1
    while (last > 0 && blocks[last]!.type === 'space') last--
    for (const [i, token] of blocks.entries()) {
      const html =
        token.type === 'space' ? '' : isOpenFence(token) ? codeHtml(openCode(token), token.lang as string, true) : parsed(token.raw, workspaceLinks)
      // A closed fence followed by a new block cannot be extended by it.
      // Reuse its highlighted HTML even while the very next list grows.
      if (i < last - 1 || (i < last && token.type === 'code' && !isOpenFence(token))) {
        this.settled += token.raw
        if (html) this.done.push(html)
      } else if (html) open.push(html)
    }
    return [...this.done, ...open]
  }
}

/** A possible closing fence is not another line of code. If it turns
 * out to be literal, the next character restores the whole line. */
function openCode(token: Token & { type: 'code' }): string {
  const code = token.text as string
  const marker = token.raw.trimStart()[0]
  const last = code.slice(code.lastIndexOf('\n') + 1)
  return /^ {0,3}(`{1,2}|~{1,2})$/.test(last) && last.trimStart()[0] === marker && token.raw.endsWith(last)
    ? code.slice(0, Math.max(0, code.length - last.length - 1)) : code
}

/** A code block whose closing line is not written yet: highlighted once, when it is whole. */
function isOpenFence(token: Token): token is Token & { type: 'code' } {
  return token.type === 'code' && token.codeBlockStyle !== 'indented' && !/\n {0,3}(?:`{3,}|~{3,})[ \t]*\n*$/.test(token.raw)
}