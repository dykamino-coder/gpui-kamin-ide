import { isTranscriptRecord } from '../../shared/jsonl-record'
import fsp from 'fs/promises'
import { isChatStoredEntry } from '@kamin/bridge-client/transcript'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { Tagged } from './jsonl-replay'

export const HISTORY_PAGE_BYTES = 512 * 1024
export const HISTORY_PAGE_RECORDS = 200
/** How far one request may read past records the chat has no use for. */
export const HISTORY_SKIP_BYTES = 32 * 1024 * 1024

/** Read backwards by authoritative byte position. A page never parses the
 * prefix of a transcript. `nextPos` also advances over malformed/bookkeeping
 * windows, so an empty page is not mistaken for the start of history. */
export async function readHistoryPage(
  file: string,
  beforePos: number,
  lower = 0,
  count = HISTORY_PAGE_RECORDS,
): Promise<{ records: JsonlEntry[]; nextPos: number; bytesRead: number; endPos: number }> {
  const fh = await fsp.open(file, 'r')
  try {
    const size = (await fh.stat()).size
    lower = Math.min(size, Math.max(0, lower))
    const end = Math.min(size, Math.max(lower, Number.isNaN(beforePos) ? size : beforePos))
    // Grow only for an oversized row. Scan each new block once and join
    // once, so a long tool result does not copy the whole tail per block.
    let start = end
    let newlines = 0
    const chunks: Buffer[] = []
    while (start > lower && newlines < 2) {
      const length = Math.min(HISTORY_PAGE_BYTES, start - lower)
      start -= length
      const chunk = Buffer.allocUnsafe(length)
      for (let offset = 0; offset < length;) {
        const read = await fh.read(chunk, offset, length - offset, start + offset)
        if (!read.bytesRead) throw new Error('History file truncated while reading a page')
        offset += read.bytesRead
      }
      chunks.push(chunk)
      const first = chunk.indexOf(10)
      if (first >= 0) newlines += first === chunk.lastIndexOf(10) ? 1 : 2
    }
    const bytesRead = end - start
    const buf = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks.reverse(), bytesRead)
    let nl = buf.lastIndexOf(10)
    const endPos = start + nl + 1
    const first = start === lower ? 0 : buf.indexOf(10) + 1
    const limit = Math.min(HISTORY_PAGE_RECORDS, Math.max(1, Math.trunc(count)))
    const records: JsonlEntry[] = []
    // Work from the newest complete line. Dense pages can contain thousands
    // of older rows which will be parsed when the next page is requested.
    while (nl >= first && records.length < limit) {
      const lineEnd = nl
      nl = lineEnd > 0 ? buf.lastIndexOf(10, lineEnd - 1) : -1
      const pos = start + nl + 1
      try {
        const row = JSON.parse(buf.toString('utf8', nl + 1, lineEnd)) as Tagged
        if (!isTranscriptRecord(row)) continue
        row._pos = pos
        row._posEnd = start + lineEnd + 1
        row._ord = pos
        records.push(row)
      } catch {
        /* skip malformed rows, with forward progress */
      }
    }
    // Claude writes one record per assistant block. If a byte or row limit
    // cut into a message, leave its partial suffix for the preceding page.
    // Always return at least one record, even for a message larger than a page.
    const oldest = records.at(-1) as (Tagged & { apiBlockIndex?: number }) | undefined
    const id = oldest?.message?.id
    if (id && oldest?.type === 'assistant' && (oldest.apiBlockIndex ?? 0) > 0 && oldest._pos! > lower) {
      let keep = records.length - 1
      while (keep > 0 && records[keep - 1]!.type === 'assistant' && records[keep - 1]!.message?.id === id) keep--
      if (keep > 0) records.length = keep
    }
    const nextPos = (records.at(-1) as Tagged | undefined)?._pos ?? start + first
    return { records: records.reverse(), nextPos, bytesRead, endPos }
  } finally {
    await fh.close()
  }
}

/** The page a chat asks for: only the records it keeps. The CLI's own records can
 *  lie between two messages by the thousand (90 MB of copied requests once), and a
 *  page without a message looks like the start of the chat until the next comes. */
export async function readChatPage(
  file: string,
  beforePos: number,
  lower = 0,
  wanted: () => boolean = () => true,
): ReturnType<typeof readHistoryPage> {
  let page = await readHistoryPage(file, beforePos, lower)
  const { endPos } = page
  let { bytesRead } = page
  let records = page.records.filter(isChatStoredEntry)
  while (!records.length && page.nextPos > lower && bytesRead < HISTORY_SKIP_BYTES && wanted()) {
    page = await readHistoryPage(file, page.nextPos, lower)
    bytesRead += page.bytesRead
    records = page.records.filter(isChatStoredEntry)
  }
  return { records, nextPos: page.nextPos, bytesRead, endPos }
}
