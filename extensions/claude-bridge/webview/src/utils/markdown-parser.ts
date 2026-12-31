// The Markdown the chat reads: CommonMark with GitHub's tables, task lists and
// line breaks, by `marked` (the parser Claude Code's own terminal view uses).
// What differs, and why:
//  - HTML is never markup here: a tag the model wrote is shown as it wrote it;
//  - a Windows path keeps its backslashes: `\.` and `\-` are not escapes;
//  - only `~~two~~` strikes text out: `~5 MB` is "about";
//  - a quote ends at the first line without its marker;
//  - bold ends before a letter too: models write `**Result:**done`;
//  - an address with a national domain is a link.
import { Marked, Tokenizer, type Tokens } from 'marked'
import { checkboxHtml, cellHtml, codeHtml, escapeHtml, inlineCodeHtml, linkHtml, listHtml, itemHtml, tableHtml, STYLE, workspaceLinkHtml } from './markdown-html'

/** Quotes nested deeper than this stay text: the source is not trusted. */
const MAX_QUOTES = 64

/** `[label](C:\path with spaces\a.ts:3)`: CommonMark takes no spaces in a bare address. */
const DRIVE_LINK = /^\[([^\]\n]+)\]\(((?:file:\/\/\/|\/)?[a-z]:[\\/][^()<>\n]+)\)/i

// The chat also accepts an unquoted drive path containing spaces.
export function unfinishedDriveLink(source: string): boolean {
  return DRIVE_LINK.exec(source + ')')?.[0].length === source.length + 1
}

function create(workspaceLinks: boolean): Marked {
  let quotes = 0
  let lists = 0
  return new Marked({
    gfm: true,
    breaks: true,
    tokenizer: {
      html: () => undefined,
      tag: () => undefined,
      escape(src) {
        return /^\\[.\-]/.test(src) ? undefined : false
      },
      del(src) {
        return src.startsWith('~~') ? false : undefined
      },
      emStrong(src, maskedSrc, prevChar) {
        const token = Tokenizer.prototype.emStrong.call(this, src, maskedSrc, prevChar)
        if (token) return token as Tokens.Strong | Tokens.Em
        // The mask hides code and links, whose own asterisks are not markers.
        const bold = /^\*\*(?=[^\s*])[^*\n]*[^\s*]\*\*(?!\*)/.exec(maskedSrc.slice(-src.length))?.[0]
        if (!bold) return undefined
        const raw = src.slice(0, bold.length)
        const text = raw.slice(2, -2)
        return { type: 'strong', raw, text, tokens: this.lexer.inlineTokens(text, []) }
      },
      url(src) {
        const token = Tokenizer.prototype.url.call(this, src)
        if (token) return token as Tokens.Link
        const raw = /^https?:\/\/[^\s<>"'`]+/i.exec(src)?.[0].replace(/[.,;:!?)\]*_]+$/, '')
        if (!raw || this.lexer.state.inLink) return undefined
        return { type: 'link', raw, text: raw, href: raw, autolink: true, tokens: [{ type: 'text', raw, text: raw }] }
      },
      blockquote(src) {
        const own = quotes < MAX_QUOTES && /^(?: {0,3}>[^\n]*(?:\n|$))+/.exec(src)?.[0]
        if (!own) return undefined
        quotes++
        try {
          return Tokenizer.prototype.blockquote.call(this, own) as Tokens.Blockquote | undefined
        } finally {
          quotes--
        }
      },
    },
    renderer: {
      code: ({ text, lang }) => codeHtml(text, lang),
      codespan: ({ text }) => inlineCodeHtml(text),
      blockquote({ tokens }) {
        return `<blockquote>${this.parser.parse(tokens)}</blockquote>`
      },
      heading({ tokens, depth }) {
        return `<h${depth} style="${STYLE.heading[depth - 1]}">${this.parser.parseInline(tokens)}</h${depth}>`
      },
      hr: () => `<hr style="${STYLE.rule}">`,
      paragraph({ tokens }) {
        return `<p style="${STYLE.paragraph}">${this.parser.parseInline(tokens)}</p>`
      },
      list(token) {
        const nested = lists++ > 0
        try {
          return listHtml(token, token.items.map((item) => itemHtml(item, this.parser.parse(item.tokens))).join(''), nested)
        } finally {
          lists--
        }
      },
      checkbox: ({ checked }) => checkboxHtml(checked),
      table(token) {
        const row = (cells: Tokens.TableCell[]) => cells.map((cell) => cellHtml(cell, this.parser.parseInline(cell.tokens))).join('')
        return tableHtml(row(token.header), token.rows.map(row))
      },
      link({ href, tokens, raw, autolink }) {
        return linkHtml(autolink && /^www\./i.test(raw) ? raw : href, this.parser.parseInline(tokens), raw, workspaceLinks)
      },
      // A remote picture is not fetched from the chat: its address is offered.
      image: ({ href, text, raw }) => linkHtml(href, escapeHtml(text || href), raw, workspaceLinks),
    },
    extensions: workspaceLinks
      ? [
          {
            name: 'driveLink',
            level: 'inline',
            start: (src) => src.indexOf('['),
            tokenizer(src) {
              const match = DRIVE_LINK.exec(src)
              if (!match) return undefined
              return { type: 'driveLink', raw: match[0], href: match[2]!.trim(), tokens: this.lexer.inlineTokens(match[1]!, []) }
            },
            renderer(token) {
              return workspaceLinkHtml(token.href as string, this.parser.parseInline(token.tokens ?? []))
            },
          },
        ]
      : [],
  })
}

const parsers: { chat?: Marked; page?: Marked } = {}
/** `workspaceLinks`: a link to a file of the project opens it in the editor. */
export function markdownParser(workspaceLinks: boolean): Marked {
  return workspaceLinks ? (parsers.chat ??= create(true)) : (parsers.page ??= create(false))
}