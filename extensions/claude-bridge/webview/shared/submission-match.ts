import { withoutBridgeContext } from './bridge-context.js'
import { normalizePrompt as norm, promptContent } from '../../server/src/shared/prompt-text.js'

export interface LocalQueueItem {
  id: string
  content: string
  enqueuedAt: number
  /** Только строки после этой позиции могут подтвердить отправку. */
  afterOrd: number
  /** Browser queue отображает решение host, desktop использует локальный matcher. */
  hostOwned?: boolean
  /** Server time (ms): a row with an older CLI timestamp cannot confirm it. */
  notBefore?: number
  requireOrdinal?: boolean
}

export interface QueueEntry {
  type: string
  uuid?: string
  _ord?: number
  timestamp?: string
  isMeta?: boolean
  isSidechain?: boolean
  agentId?: string
  content?: unknown
  message?: { content: unknown }
  attachment?: { type?: string; prompt?: string }
}

export function queueWatermark(entries: readonly QueueEntry[]): number {
  return entries.reduce((max, row) => Math.max(max, row._ord ?? -1), -1)
}

export function queueRowIdentity(row: QueueEntry): string | undefined {
  if (row.uuid) return `uuid:${row.uuid}`
  if (typeof row._ord === 'number') return `ord:${row._ord}`
}

function attachmentOnly(content: string): boolean {
  const lines = content.trim().split(/\r?\n/)
  return lines.every(line => /^(?:\/|[A-Za-z]:[\\/]).*\.(?:png|jpg|jpeg|gif|webp|svg|pdf)$/i.test(line.trim()))
}

const IMAGE_PLACEHOLDER = /^(?:\[Image #\d+\]\s*)+$/i

/** `/name args` as typed: the CLI reads only the first line as the command. */
function typedCommand(text: string): string | undefined {
  const match = /^\s*\/([A-Za-z][\w:-]*)(?:[ \t]+([^\n]*))?(?:\n|$)/.exec(text)
  return match ? `${match[1]!.toLowerCase()} ${norm(match[2] ?? '')}` : undefined
}

/** The command a transcript row records (`<command-name>` / `<command-args>`). */
function recordedCommand(text: string): string | undefined {
  const name = /<command-name>\s*\/?([^<\s]+)\s*<\/command-name>/i.exec(text)?.[1]
  if (!name) return undefined
  return `${name.toLowerCase()} ${norm(/<command-args>([\s\S]*?)<\/command-args>/i.exec(text)?.[1] ?? '')}`
}

/** Output of a local command: it follows the command, it never is one. */
const COMMAND_OUTPUT = /^\s*<local-command-(?:stdout|stderr|caveat)>/i

type QueueRow = {
  entry: QueueEntry
  ord: number
  ts: number
  position: number
}

// Positions are sorted, but timestamps and ordinal cutoffs can differ for
// adjacent submissions. Skip only the prefix already claimed by earlier items.
function firstEligible(rows: QueueRow[], cursor: number, item: LocalQueueItem): QueueRow | undefined {
  let lo = 0, hi = rows.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (rows[mid]!.position < cursor) lo = mid + 1
    else hi = mid
  }
  for (; lo < rows.length; lo++) {
    const row = rows[lo]!
    if (!(row.ord > item.afterOrd) || (item.requireOrdinal && typeof row.entry._ord !== 'number')) continue
    // The server and CLI can round the same instant differently.
    if (item.notBefore !== undefined && Number.isFinite(row.ts) && row.ts < item.notBefore - 2000) continue
    return row
  }
}

/** Один matcher для desktop queue и headless host; системные notices и
 * tool_result не подтверждают отправку. Одна строка принимает только один item.
 * A slash command is confirmed only by a row recording that same command, never
 * by position: an empty command-output row cannot acknowledge an arbitrary item. */
export function matchSubmissionQueue(
  items: readonly LocalQueueItem[],
  entries: readonly QueueEntry[],
  consumed?: Pick<ReadonlySet<string>, 'has'>,
): Array<{ item: LocalQueueItem; entry: QueueEntry }> {
  if (!items.length) return []
  const oldest = items.reduce((min, item) => Math.min(min, item.afterOrd), Infinity)
  const rows = new Map<string, QueueRow[]>()
  const commands = new Map<string, QueueRow[]>()
  const attachments: QueueRow[] = []
  // Index only requested keys. Never keep normalized copies of unrelated
  // large messages alive while walking the rest of the transcript.
  const pending = items.map(item => {
    const text = norm(item.content)
    const command = typedCommand(item.content)
    rows.set(text, [])
    if (command !== undefined) commands.set(command, [])
    return { item, text, command }
  })
  const seen = new Set<string>()
  for (const [position, entry] of entries.entries()) {
    const identity = queueRowIdentity(entry)
    if (identity && (consumed?.has(identity) || seen.has(identity))) continue
    if (identity) seen.add(identity)
    const ord = entry._ord ?? Number.MAX_SAFE_INTEGER
    // Keep old identities above: replay can repeat a UUID with a newer ordinal.
    if (ord <= oldest || entry.isSidechain || entry.agentId || entry.isMeta) continue
    let text: string
    let command: string | undefined
    let repeated: string | undefined
    if (entry.type === 'attachment' && entry.attachment?.type === 'queued_command' &&
        typeof entry.attachment.prompt === 'string') {
      text = norm(entry.attachment.prompt)
    } else if (entry.type === 'system' && typeof entry.content === 'string' && /<command-name>/i.test(entry.content)) {
      text = norm(entry.content)
      command = recordedCommand(entry.content)
    } else if (entry.type === 'user') {
      const content = entry.message?.content
      const raw = promptContent(content)
      if (raw === undefined) continue
      const visible = withoutBridgeContext(raw)
      if (COMMAND_OUTPUT.test(visible)) continue
      command = recordedCommand(visible)
      text = norm(visible)
      // Duplicated text blocks are still one user row, never two receipts.
      if (!command && Array.isArray(content) && content.length > 1 && typeof content[0]?.text === 'string' &&
          content.every(block => block?.type === 'text' && block.text === content[0].text)) {
        repeated = norm(content[0].text)
      }
    } else continue
    const exact = rows.get(text)
    const echo = command && commands.get(command)
    const duplicate = repeated && rows.get(repeated)
    const image = !command && IMAGE_PLACEHOLDER.test(text)
    if (!exact && !echo && !duplicate && !image) continue
    const row = { entry, position, ord, ts: entry.timestamp ? Date.parse(entry.timestamp) : NaN }
    exact?.push(row)
    if (echo) echo.push(row)
    if (duplicate && duplicate !== exact) duplicate.push(row)
    if (image) attachments.push(row)
  }
  const matches: Array<{ item: LocalQueueItem; entry: QueueEntry }> = []
  let cursor = 0
  for (const { item, text, command } of pending) {
    let match = firstEligible(rows.get(text)!, cursor, item)
    if (command !== undefined) {
      const echo = firstEligible(commands.get(command)!, cursor, item)
      if (echo && (!match || echo.position < match.position)) match = echo
    }
    if (!match && attachments.length && attachmentOnly(item.content)) match = firstEligible(attachments, cursor, item)
    if (match) {
      matches.push({ item, entry: match.entry })
      cursor = match.position + 1
    }
  }
  return matches
}
