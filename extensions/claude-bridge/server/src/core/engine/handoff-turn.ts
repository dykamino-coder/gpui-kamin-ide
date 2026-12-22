import type { ContentBlock } from '@kamin/bridge-contracts/jsonl-types'

export interface HandoffTurn {
  role: 'user' | 'assistant' | 'system'
  text: string
  /** Authoring engine/model for assistant turns (e.g. "Claude (claude-opus-4-6)"). */
  author?: string
}

export interface KeptTurn extends HandoffTurn {
  index: number
  /** Log line of the turn's first entry, and that entry's uuid. */
  line: number
  uuid: string | null
  /** Timestamp of the turn's first entry. */
  ts: string | null
  /** turnBytes once the turn is complete; null while it may still grow. */
  size: number | null
  /** turnBytes so far, kept up to date while the turn grows. */
  running: number
  /** Older checkpoints store the full text and have neither field. */
  omitted?: number
  request?: { head: string; chars: number }
}

export const bytes = (text: string) => Buffer.byteLength(text, 'utf8')

/** The last `limit` bytes of `text`, cut on a character boundary. */
export function tailBytes(text: string, limit: number): string {
  if (limit <= 0) return ''
  if (text.length <= limit && bytes(text) <= limit) return text
  // The suffix cannot contain more UTF-16 units than its UTF-8 byte budget.
  const buf = Buffer.from(text.slice(-limit), 'utf8')
  let start = buf.length - limit
  while (start < buf.length && (buf[start]! & 0xc0) === 0x80) start++
  return buf.subarray(start).toString('utf8')
}

export const label = (role: HandoffTurn['role'], author?: string) =>
  role === 'user' ? 'User' : role === 'system' ? '' : author ? `Assistant [${author}]` : 'Assistant'

function renderTurn(t: HandoffTurn): string {
  const prefix = label(t.role, t.author)
  return prefix ? `${prefix}: ${t.text}` : t.text
}

export function renderTurns(turns: readonly HandoffTurn[]): string {
  return turns.map(renderTurn).join('\n\n')
}

/** Rendered size of one turn plus its separator, as the budget counts it. */
export function turnBytes(t: HandoffTurn): number {
  const prefix = label(t.role, t.author)
  return bytes(t.text) + (prefix ? bytes(prefix) + 2 : 0) + 2
}

const REQUEST_CHARS = 200

/** Pieces are already flattened and trimmed. The newline between them
 *  contributes one space to the request list, even across checkpoints. */
function requestPart(text: string, previous?: KeptTurn['request']) {
  const normalized = text.replace(/\s+/g, ' ')
  const chars = normalized.length + (previous ? previous.chars + 1 : 0)
  if (previous && previous.head.length === REQUEST_CHARS) return { head: previous.head, chars }
  const start = previous ? previous.head + ' ' + normalized : normalized
  // A sliced string can keep a multi-megabyte parent alive in V8.
  const head =
    start.length <= REQUEST_CHARS ? start : Buffer.from(start.slice(0, REQUEST_CHARS), 'utf16le').toString('utf16le')
  return { head, chars }
}

export function requestLine(t: KeptTurn): string {
  const { head, chars } = t.request ?? requestPart(t.text)
  return chars > REQUEST_CHARS ? `- ${head}… (${chars} chars)` : `- ${head}`
}

/** A single logical turn can span thousands of entries. Retain one whole
 *  budget after crossing two to amortize copying during streaming. The
 *  original byte count still decides which turns fit and what was omitted. */
export function retainTail(t: KeptTurn, budget: number): void {
  const limit = Math.max(1000, budget)
  if (t.running - (t.omitted ?? 0) <= 2 * limit) return
  if (t.role === 'user') t.request ??= requestPart(t.text)
  t.text = tailBytes(t.text, limit)
  t.omitted = t.running - turnBytes(t)
}

export function appendPiece(t: KeptTurn, text: string, budget: number): void {
  if (t.request) t.request = requestPart(text, t.request)
  t.text += '\n' + text
  t.running += bytes(text) + 1
  retainTail(t, budget)
}

export function resultText(content: string | ContentBlock[]): string {
  if (typeof content === 'string') return content
  return content
    .map((b) => (b.type === 'text' ? b.text : b.type === 'tool_result' ? resultText(b.content) : `[${b.type}]`))
    .join('\n')
}
