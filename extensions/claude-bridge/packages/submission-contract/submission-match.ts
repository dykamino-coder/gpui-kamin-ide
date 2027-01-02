import { withoutBridgeContext } from './bridge-context.js'
import { promptEnding, type EndedPrompt } from './prompt-ending.js'
import {
  isMainTranscriptRow,
  mainPromptText,
  normalizePrompt as norm,
  picturedPrompt,
  pictureSources,
  samePictured,
  type TranscriptScope,
} from './prompt-text.js'

export interface LocalQueueItem {
  id: string
  uuid?: string
  engine?: string | undefined
  content: string
  enqueuedAt: number
  /** Only later transcript rows can confirm this send. */
  afterOrd: number
  /** Browser queues defer to the host. Desktop queues reconcile locally. */
  hostOwned?: boolean
  /** Server time (ms): a row with an older CLI timestamp cannot confirm it. */
  notBefore?: number
  requireUuid?: boolean
  requireSubmissionId?: boolean
  requireOrdinal?: boolean
}

export interface QueueEntry extends TranscriptScope {
  type: string
  submissionId?: string
  engine?: string | undefined
  uuid?: string
  parentUuid?: string | null
  _ord?: number
  timestamp?: string | undefined
  content?: unknown
  message?: { content?: unknown }
  attachment?: { type?: string; prompt?: unknown }
}

export function queueWatermark(entries: readonly QueueEntry[]): number {
  return entries.reduce((max, row) => Math.max(max, row._ord ?? -1), -1)
}

export function queueRowIdentity(row: QueueEntry): string | undefined {
  if (row.uuid) return `uuid:${row.uuid}`
  if (typeof row._ord === 'number') return `ord:${row._ord}`
}

/** `/name args` as typed: the CLI reads only the first line as the command. A name is a file's
 *  name: any letters, dots and brackets. A path only looks like one, and no row records it. */
export function typedCommand(text: string): string | undefined {
  const match = /^\s*\/([^\s/]\S*)(?:[ \t]+([^\n]*))?(?:\n|$)/.exec(text)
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

/** `ended`: the row does not confirm the send, it says the message was turned away. */
export type QueueMatch = { item: LocalQueueItem; entry: QueueEntry; ended?: EndedPrompt }

type QueueRow = {
  entry: QueueEntry
  ended?: EndedPrompt | undefined
  ord: number
  ts: number
  position: number
  /** What the row says and the files of its pictures, when it can be a prompt with pictures. */
  pictured?: { text: string; sources?: string[] | undefined }
}

// Positions are sorted, but timestamps and ordinal cutoffs can differ for
// adjacent submissions. Skip only the prefix already claimed by earlier items.
function firstEligible(
  rows: QueueRow[],
  cursor: number,
  item: LocalQueueItem,
  used: ReadonlySet<number>,
  pictured?: true,
): QueueRow | undefined {
  let lo = 0,
    hi = rows.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (rows[mid]!.position < cursor) lo = mid + 1
    else hi = mid
  }
  for (; lo < rows.length; lo++) {
    const row = rows[lo]!
    if (used.has(row.position) || (pictured && !samePictured(item.content, row.pictured!.text, row.pictured!.sources))) continue
    if (!(row.ord > item.afterOrd) || (item.requireOrdinal && typeof row.entry._ord !== 'number')) continue
    if (item.requireUuid && !row.entry.uuid) continue
    if (item.uuid && row.entry.uuid !== item.uuid) continue
    if (row.entry.submissionId && row.entry.submissionId !== item.id) continue
    if (item.engine && row.entry.engine && row.entry.engine !== item.engine) continue
    // The server and CLI can round the same instant differently.
    if (item.notBefore !== undefined && Number.isFinite(row.ts) && row.ts < item.notBefore - 2000) continue
    return row
  }
}

/** Match each main user row at most once, in both the desktop and headless host.
 * System notices and tool results cannot acknowledge a send.
 * A slash command is confirmed only by a row recording that same command, never
 * by position: an empty command-output row cannot acknowledge an arbitrary item.
 * The record of a prompt that was turned away takes its place in the same order,
 * by the prompt it quotes: of two equal sends, one refused and one stored, each
 * gets its own answer. A turned away prompt that stayed has a row of its own. */
export function matchSubmissionQueue(
  items: readonly LocalQueueItem[],
  entries: readonly QueueEntry[],
  consumed?: Pick<ReadonlySet<string>, 'has'>,
): QueueMatch[] {
  if (!items.length) return []
  const oldest = items.reduce((min, item) => Math.min(min, item.afterOrd), Infinity)
  const rows = new Map<string, QueueRow[]>()
  const commands = new Map<string, QueueRow[]>()
  const pictured = new Map<string, QueueRow[]>()
  // Index only requested keys. Never keep normalized copies of unrelated
  // large messages alive while walking the rest of the transcript.
  const pending = items.map((item) => {
    const text = item.uuid ? '' : norm(item.content)
    const command = item.uuid ? undefined : typedCommand(item.content)
    rows.set(text, [])
    const pictures = item.uuid ? undefined : picturedPrompt(item.content)
    if (command !== undefined) commands.set(command, [])
    if (pictures !== undefined) pictured.set(pictures, [])
    return { item, text, command, pictures }
  })
  // Hashing an unrelated trimmed history string can copy its entire backing text.
  // Only equal-length normalized keys can match any pending prompt.
  const textLengths = new Set([...rows.keys()].map((text) => text.length))
  const identities = new Map<string, QueueRow[]>()
  for (const { item } of pending) identities.set(item.uuid ? `uuid:${item.uuid}` : `id:${item.id}`, [])
  const textFallback = items.some((item) => !item.uuid && !item.requireSubmissionId)
  const seen = new Set<string>()
  for (const [position, entry] of entries.entries()) {
    const identity = queueRowIdentity(entry)
    if (identity && (consumed?.has(identity) || seen.has(identity))) continue
    if (identity) seen.add(identity)
    const ord = entry._ord ?? Number.MAX_SAFE_INTEGER
    // Keep old identities above: replay can repeat a UUID with a newer ordinal.
    if (ord <= oldest) continue
    const key = entry.submissionId ? `id:${entry.submissionId}` : `uuid:${entry.uuid}`
    const direct = identities.get(key) ?? (entry.submissionId ? identities.get(`uuid:${entry.uuid}`) : undefined)
    if (direct && mainPromptText(entry) !== undefined) {
      direct.push({ entry, position, ord, ts: entry.timestamp ? Date.parse(entry.timestamp) : NaN })
      continue
    }
    if (entry.submissionId || !textFallback) continue
    let text: string
    let sent: string | undefined
    let command: string | undefined
    let repeated: string | undefined
    const ended = promptEnding(entry)
    if (ended) {
      if (ended.kept || ended.prompt === undefined) continue
      text = norm((sent = ended.prompt))
    } else if (entry.type === 'attachment') {
      const prompt = mainPromptText(entry)
      if (prompt === undefined) continue
      text = norm((sent = prompt))
    } else if (
      entry.type === 'system' &&
      isMainTranscriptRow(entry) &&
      typeof entry.content === 'string' &&
      /<command-name>/i.test(entry.content)
    ) {
      text = norm(entry.content)
      command = recordedCommand(entry.content)
    } else if (entry.type === 'user') {
      const content = entry.message?.content
      const raw = mainPromptText(entry)
      if (raw === undefined) continue
      const visible = withoutBridgeContext(raw)
      if (COMMAND_OUTPUT.test(visible)) continue
      command = recordedCommand(visible)
      text = norm((sent = visible))
      // Duplicated text blocks are still one user row, never two receipts.
      if (
        !command &&
        Array.isArray(content) &&
        content.length > 1 &&
        typeof content[0]?.text === 'string' &&
        content.every((block) => block?.type === 'text' && block.text === content[0].text)
      ) {
        repeated = norm(content[0].text)
      }
    } else continue
    const exact = textLengths.has(text.length) ? rows.get(text) : undefined
    const echo = command && commands.get(command)
    const duplicate = repeated && textLengths.has(repeated.length) && rows.get(repeated)
    const pictures = pictured.size && !command && sent !== undefined ? picturedPrompt(sent) : undefined
    const shown = pictures === undefined ? undefined : pictured.get(pictures)
    if (!exact && !echo && !duplicate && !shown) continue
    const told = shown && { pictured: { text: sent!, sources: pictureSources(entries[position + 1], entry.uuid) } }
    const row = { entry, ended, position, ord, ...told, ts: entry.timestamp ? Date.parse(entry.timestamp) : NaN }
    exact?.push(row)
    if (echo) echo.push(row)
    if (duplicate && duplicate !== exact) duplicate.push(row)
    shown?.push(row)
  }
  const matches: QueueMatch[] = []
  let cursor = 0
  const used = new Set<number>()
  const directMatches = new Map<LocalQueueItem, QueueRow>()
  // Reserve explicit identities before any text fallback can steal their rows.
  for (const { item } of pending) {
    const candidates = identities.get(item.uuid ? `uuid:${item.uuid}` : `id:${item.id}`) ?? []
    const match = firstEligible(candidates, 0, item, used)
    if (match) {
      directMatches.set(item, match)
      used.add(match.position)
    }
  }
  for (const { item, text, command, pictures } of pending) {
    let match = directMatches.get(item)
    if (!match && item.requireSubmissionId) continue
    if (!match && !item.uuid) match = firstEligible(rows.get(text)!, cursor, item, used)
    if (!match && !item.uuid && command !== undefined) {
      const echo = firstEligible(commands.get(command)!, cursor, item, used)
      if (echo) match = echo
    }
    if (!match && pictures !== undefined) match = firstEligible(pictured.get(pictures)!, cursor, item, used, true)
    if (match) {
      matches.push({ item, entry: match.entry, ...(match.ended ? { ended: match.ended } : {}) })
      used.add(match.position)
      if (!directMatches.has(item)) cursor = match.position + 1
    }
  }
  return matches
}
