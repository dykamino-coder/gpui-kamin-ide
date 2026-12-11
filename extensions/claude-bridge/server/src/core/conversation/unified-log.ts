// The single normalized transcript of a conversation that spans engines
// (manifest.ts). It is an ordinary Bridge transcript file — one JsonlEntry per
// line — so the client's replay, paging and local mirror work on it unchanged.
//
// Entries keep their uuids. Each segment's native transcript starts its own
// parent chain, so the first entry of a segment (and any entry whose parent the
// log does not hold) is re-parented onto the log's last entry: the client walks
// one chain from the newest entry back, and a segment left on its own chain
// would read as an abandoned branch and vanish from the chat.

import fs from 'node:fs'
import path from 'node:path'
import { SharedWhileHeld } from './shared-while-held'
import type { ContentBlock, JsonlEntry } from '../../shared/jsonl-types'
import { StringDecoder } from 'node:string_decoder'
import type { AgentEngineId } from '../../shared/agent-events'
import { noteAppended } from '../engine/transcript-digest'
import { ENGINE_CONTEXT_SUBTYPE, ENGINE_COST_SUBTYPE, ENGINE_USAGE_SUBTYPE } from '../../shared/engine-accounting'
import {
  buildSwitchEntry,
  ENGINE_SWITCH_SUBTYPE,
  readSingleEngineSwitches,
  type SingleEngineSwitchRecord,
} from './switch-record'

type Entry = JsonlEntry & { uuid?: string; parentUuid?: string | null; subtype?: string }

export { ENGINE_SWITCH_SUBTYPE }

/** Rows that hang on the chain but never parent the next entry: sub-agent side
 *  chains, usage records (`system/api_usage`) and engine-reported cost. */
export function offChain(e: { isSidechain?: unknown; type?: unknown; subtype?: unknown }): boolean {
  return (
    Boolean(e.isSidechain) ||
    (e.type === 'system' &&
      (e.subtype === ENGINE_USAGE_SUBTYPE ||
        e.subtype === ENGINE_COST_SUBTYPE ||
        e.subtype === ENGINE_CONTEXT_SUBTYPE ||
        e.subtype === 'codex_turn_request'))
  )
}

/** Bytes read per step by the whole-log scans below: they run on the server's
 *  event loop, so neither holds the log in memory as one string. */
const SCAN_CHUNK = 1024 * 1024

/** Lines of `file` from the end backwards, read in chunks; stops when `visit`
 *  returns true. */
export function visitLinesBackwards(file: string, visit: (line: string) => boolean, strict = false): void {
  let fd: number | undefined
  try {
    fd = fs.openSync(file, 'r')
    let pos = fs.fstatSync(fd).size
    let carry = Buffer.alloc(0)
    const buf = Buffer.allocUnsafe(SCAN_CHUNK)
    while (pos > 0) {
      const len = Math.min(SCAN_CHUNK, pos)
      pos -= len
      fs.readSync(fd, buf, 0, len, pos)
      const data = carry.length ? Buffer.concat([buf.subarray(0, len), carry]) : buf.subarray(0, len)
      let end = data.length
      for (let nl = data.lastIndexOf(10, end - 1); nl !== -1; nl = data.lastIndexOf(10, end - 1)) {
        if (visit(data.subarray(nl + 1, end).toString('utf8'))) return
        end = nl
        if (end === 0) break
      }
      carry = Buffer.from(data.subarray(0, end))
    }
    if (carry.length) visit(carry.toString('utf8'))
  } catch (error) {
    if (strict) throw error
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

/** Last main-chain uuid in a transcript file (side chains and usage rows
 *  skipped), read from the end. */
export function lastUuidIn(file: string): string | null {
  let found: string | null = null
  visitLinesBackwards(file, (line) => {
    if (!line.trim()) return false
    try {
      const e = JSON.parse(line) as { uuid?: unknown; isSidechain?: unknown; type?: unknown; subtype?: unknown }
      if (typeof e.uuid === 'string' && e.uuid && !offChain(e)) {
        found = e.uuid
        return true
      }
    } catch {
      /* torn line */
    }
    return false
  })
  return found
}
/** A crash mid-append leaves a line without its newline: cut it, so the next
 *  append does not glue onto it. The copy position (manifest) is saved after
 *  the append, so the pump copies that entry again. */
export function cutTornTail(file: string): void {
  let fd: number | undefined
  try {
    fd = fs.openSync(file, 'r+')
    const size = fs.fstatSync(fd).size
    if (size === 0) return
    const tail = Buffer.alloc(Math.min(size, 64 * 1024))
    fs.readSync(fd, tail, 0, tail.length, size - tail.length)
    if (tail[tail.length - 1] === 0x0a) return
    const nl = tail.lastIndexOf(0x0a)
    let keep = nl >= 0 ? size - tail.length + nl + 1 : 0
    if (nl < 0 && size > tail.length) {
      // A torn line longer than the window: find its start the slow way.
      keep = fs.readFileSync(file).lastIndexOf(0x0a) + 1
    }
    fs.ftruncateSync(fd, keep)
  } catch {
    /* no log yet */
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

/** Uuids the log holds: an entry copied again (a pump position saved late
 *  before a crash, a compaction successor that repeats its history) is not
 *  appended twice. */
type LineRange = { offset: number; end: number }

function textOf(entry: JsonlEntry): string {
  const content = entry.message?.content
  return typeof content === 'string'
    ? content
    : (content
        ?.filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('') ?? '')
}

/** A regex capture is a slice of the string it was found in: keeping it would
 *  keep the whole 1 MB chunk alive for as long as the index lives. */
function ownCopy(id: string): string {
  return Buffer.from(id, 'utf8').toString('utf8')
}

function uuidsIn(
  file: string,
  recovered: Map<string, { shown: string; matched: number }>,
  assistantRows: Map<string, LineRange[]>,
): Set<string> {
  const out = new Set<string>()
  let fd: number | undefined
  try {
    fd = fs.openSync(file, 'r')
    const buf = Buffer.allocUnsafe(SCAN_CHUNK)
    let carry = ''
    const decoder = new StringDecoder('utf8')
    let pos = 0
    let lineOffset = 0
    for (;;) {
      const n = fs.readSync(fd, buf, 0, SCAN_CHUNK, pos)
      if (n === 0) break
      pos += n
      // Whole lines only: a uuid never spans two chunks.
      const decoded = carry + decoder.write(buf.subarray(0, n))
      const nl = decoded.lastIndexOf('\n')
      const text = decoded.slice(0, nl + 1)
      carry = decoded.slice(nl + 1)
      for (const m of text.matchAll(/"uuid":"([^"]+)"/g)) out.add(ownCopy(m[1]!))
      for (const line of text.split('\n').slice(0, -1)) {
        const offset = lineOffset
        lineOffset += Buffer.byteLength(line) + 1
        if (/"type"\s*:\s*"assistant"/.test(line)) {
          try {
            const entry = JSON.parse(line) as JsonlEntry
            if (entry.message?.id) {
              const rows = assistantRows.get(entry.message.id) ?? []
              rows.push({ offset, end: lineOffset })
              assistantRows.set(entry.message.id, rows)
            }
            if (entry.message?.id && entry.bridgeRecovery)
              recovered.set(entry.message.id, { shown: entry.bridgeRecovery.shownText, matched: 0 })
            if (entry.message?.id && entry.bridgeRecoveryMatched !== undefined) {
              const state = recovered.get(entry.message.id)
              if (state) state.matched = Math.max(state.matched, entry.bridgeRecoveryMatched)
            }
          } catch {
            /* invalid records are not receipts */
          }
        }
      }
    }
    for (const m of carry.matchAll(/"uuid":"([^"]+)"/g)) out.add(ownCopy(m[1]!))
  } catch {
    /* no log yet */
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
  return out
}

// One writer per log file: the leaving segment's last copy can still run while
// the joining segment's copy starts (session-core stops the leaving engine in
// parallel with the start), so both must append through the same chain state.
// The writer is shared only while something holds it: its index is rebuilt
// from the file, so an idle conversation keeps none of it in memory.
const writers = new SharedWhileHeld<UnifiedLog>()

export class UnifiedLog {
  private last: string | null
  /** Uuids of the segment being copied: parents inside it are kept. */
  private segment = new Set<string>()
  private readonly seen: Set<string>
  private readonly recovered = new Map<string, { shown: string; matched: number }>()
  // Keep offsets, not hundreds of MB of assistant text. Recovery reads only
  // rows of its provider message, including rows from an earlier segment.
  private readonly assistantRows = new Map<string, LineRange[]>()

  constructor(readonly file: string) {
    cutTornTail(file)
    this.last = lastUuidIn(file)
    this.seen = uuidsIn(file, this.recovered, this.assistantRows)
  }
  /** The shared writer of `file` (see `writers`). */
  static of(file: string): UnifiedLog {
    const key = path.resolve(file)
    let log = writers.get(key)
    if (!log) writers.set(key, (log = new UnifiedLog(file)))
    return log
  }

  static invalidate(file: string): void {
    writers.delete(path.resolve(file))
  }

  /** Tests: forget shared writers. */
  static resetForTests(): void {
    writers.clear()
  }

  /** Writers something still holds. */
  static liveWriters(): number {
    return writers.live()
  }

  /** Byte length of a log, without building its writer. */
  static sizeOf(file: string): number {
    try {
      return fs.statSync(file).size
    } catch {
      return 0
    }
  }

  /** Byte length of the log: where the next entry starts. */
  size(): number {
    return UnifiedLog.sizeOf(this.file)
  }

  /** Whether the log already stores a row with this UUID. */
  has(uuid: string): boolean {
    return this.seen.has(uuid)
  }

  /** A new segment starts: its entries chain onto what the log holds now. */
  beginSegment(): void {
    this.segment = new Set()
  }

  /** Recovery has Bridge's session ID. Only a canonical receipt from the
   * target native store proves that a shown range is already there. Read the
   * indexed rows of that provider message, never the preceding transcript. */
  missingFrom(items: readonly LogItem[], owns: (entry: JsonlEntry) => boolean): LogItem[] {
    return items.flatMap((item) => {
      const origin = item.entry.bridgeRecovery?.origin
      if (!origin) return [item]
      let covered = 0
      for (const range of this.assistantRows.get(origin.messageId) ?? []) {
        for (const { entry } of readLogEntries(this.file, range.offset, range.end)) {
          if (!entry.bridgeRecovery && owns(entry)) covered = Math.max(covered, entry.bridgeRecoveryMatched ?? 0)
        }
      }
      const start = Math.max(origin.start, Math.min(origin.end, covered))
      if (start >= origin.end) return []
      if (start === origin.start) return [item]
      return [
        {
          ...item,
          entry: {
            ...item.entry,
            uuid: `${item.entry.uuid}:range:${start}:${origin.end}`,
            bridgeRecovery: { ...item.entry.bridgeRecovery!, origin: { ...origin, start } },
            message: {
              ...item.entry.message!,
              content: [{ type: 'text', text: textOf(item.entry).slice(start - origin.start) }],
            },
          },
        },
      ]
    })
  }

  /** Undo an unpublished switch marker if persisting its manifest failed.
   * Keep this shared writer alive: a source pump may still hold it. */
  rollback(size: number): void {
    fs.truncateSync(this.file, size)
    this.last = lastUuidIn(this.file)
    this.segment.clear()
    this.recovered.clear()
    this.assistantRows.clear()
    this.seen.clear()
    for (const id of uuidsIn(this.file, this.recovered, this.assistantRows)) this.seen.add(id)
  }

  append(entries: readonly JsonlEntry[]): void {
    if (entries.length === 0) return
    const lines: string[] = []
    const pending = new Map<string, JsonlEntry[]>()
    const indexed: { id: string; range: LineRange }[] = []
    let offset = this.size()
    const start = offset
    const lastBefore = this.last
    const added: string[] = []
    for (const raw of entries) {
      const e = { ...(raw as Entry) }
      if (e.uuid && this.seen.has(e.uuid)) continue
      const messageKey = e.message?.id ? e.message.id : null
      if (messageKey && e.bridgeRecovery && e.message) {
        const shown = e.bridgeRecovery.shownText
        const existing = [
          ...(this.assistantRows.get(messageKey) ?? []).flatMap((range) =>
            readLogEntries(this.file, range.offset, range.end).map(({ entry }) => textOf(entry)),
          ),
          ...(pending.get(messageKey) ?? []).map(textOf),
        ].join('')
        const covered = existing.startsWith(shown) ? shown.length : shown.startsWith(existing) ? existing.length : 0
        const start = e.bridgeRecovery.origin?.start ?? shown.length - textOf(e).length
        const skip = Math.max(0, covered - start)
        const matched = this.recovered.get(messageKey)?.matched ?? covered
        this.recovered.set(messageKey, { shown, matched })
        e.bridgeRecoveryMatched = matched
        const remaining = textOf(e).slice(skip)
        // The canonical row can precede recovery, including in this same batch.
        // No second visible row or native import is needed for a covered range.
        if (!remaining) continue
        e.bridgeRecovery = {
          ...e.bridgeRecovery,
          origin: {
            messageId: messageKey,
            sourceUuid: e.bridgeRecovery.origin?.sourceUuid ?? e.uuid ?? messageKey,
            start: start + Math.min(skip, textOf(e).length),
            end: shown.length,
          },
        }
        e.message = { ...e.message, content: [{ type: 'text', text: remaining }] }
      } else if (messageKey && this.recovered.has(messageKey) && e.message) {
        const state = this.recovered.get(messageKey)!
        const shown = state.shown
        const content = e.message.content
        const text =
          typeof content === 'string'
            ? content
            : (content
                ?.filter((b) => b.type === 'text')
                .map((b) => b.text)
                .join('') ?? '')
        // Only an exact prefix proves identity. A coincidental substring is
        // never grounds for dropping native text.
        const unmatched = shown.slice(state.matched)
        let overlap = text.startsWith(shown)
          ? shown.length
          : unmatched.startsWith(text)
            ? text.length
            : text.startsWith(unmatched)
              ? unmatched.length
              : 0
        if (overlap > 0) {
          state.matched = text.startsWith(shown) ? shown.length : Math.min(shown.length, state.matched + overlap)
          e.bridgeRecoveryMatched = state.matched
        }
        const remaining =
          typeof content === 'string'
            ? content.slice(overlap)
            : content?.flatMap((block): ContentBlock[] => {
                if (block.type !== 'text') return [block]
                const skip = Math.min(overlap, block.text.length)
                overlap -= skip
                const text = block.text.slice(skip)
                return text ? [{ ...block, text }] : []
              })
        // Keep an empty native row as a durable receipt; replay must not
        // subtract the same chunk from the recovered answer twice.
        e.message = { ...e.message, content: remaining ?? [] }
      }
      if (typeof e.uuid === 'string' && e.uuid) {
        if (this.seen.has(e.uuid)) continue
        this.seen.add(e.uuid)
        added.push(e.uuid)
        const keepsParent =
          e.subtype === 'compact_boundary' || (typeof e.parentUuid === 'string' && this.segment.has(e.parentUuid))
        if (!keepsParent && !e.isSidechain) e.parentUuid = this.last
        this.segment.add(e.uuid)
        if (!offChain(e)) this.last = e.uuid
      }
      const line = JSON.stringify(e)
      lines.push(line)
      const end = offset + Buffer.byteLength(line) + 1
      if (e.type === 'assistant' && messageKey) {
        // Until the append is committed these rows are read from this batch.
        const rows = pending.get(messageKey) ?? []
        rows.push(e)
        pending.set(messageKey, rows)
        indexed.push({ id: messageKey, range: { offset, end } })
      }
      offset = end
    }
    if (lines.length === 0) return
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      fs.appendFileSync(this.file, lines.join('\n') + '\n')
    } catch (error) {
      // An unwritten row is not stored: a retry of the same UUID writes it.
      try {
        if (fs.existsSync(this.file)) fs.truncateSync(this.file, start)
      } catch {
        /* the next reader cuts a torn tail */
      }
      this.last = lastBefore
      for (const id of added) {
        this.seen.delete(id)
        this.segment.delete(id)
      }
      throw error
    }
    for (const { id, range } of indexed) {
      const rows = this.assistantRows.get(id) ?? []
      rows.push(range)
      this.assistantRows.set(id, rows)
    }
    noteAppended(this.file)
  }

  /** "→ GPT-6.1-Sol": where the conversation moved to another engine or model. */
  appendSwitchMarker(
    to: {
      engine: AgentEngineId
      model: string | null
      label: string
      fromEngine?: AgentEngineId
      fromModel?: string | null
      uuid?: string
      timestamp?: string
    },
    sessionId: string,
  ): JsonlEntry {
    const marker = buildSwitchEntry({
      ...(to.fromEngine ? { from: { engine: to.fromEngine, model: to.fromModel ?? null } } : {}),
      to: { engine: to.engine, model: to.model, label: to.label },
      sessionId,
      parentUuid: this.last,
      ...(to.uuid ? { uuid: to.uuid } : {}),
      ...(to.timestamp ? { timestamp: to.timestamp } : {}),
    })
    this.beginSegment()
    this.append([marker])
    return marker
  }
}

export interface LogItem {
  entry: JsonlEntry
  /** Byte offset of the entry's line; `end` = where the next line starts. */
  offset: number
  end: number
}

/** Skip exact native ranges before doing any I/O. Callers use complete-line
 *  bounds and still apply whole-turn and native-identity filtering. */
export function readLogOutside(
  file: string,
  from: number,
  to: number,
  ranges: readonly { from: number; to: number }[],
): LogItem[] {
  validateRange(from, to)
  for (const range of ranges) validateRange(range.from, range.to)
  const size = fs.statSync(file).size
  if (from > size || to > size) throw new Error('Conversation journal no longer contains the requested range')
  const out: LogItem[] = []
  let at = from
  for (const range of [...ranges].sort((a, b) => a.from - b.from)) {
    if (range.to <= at || range.from >= to) continue
    if (range.from > at) for (const item of readLogEntries(file, at, Math.min(range.from, to))) out.push(item)
    at = Math.max(at, range.to)
  }
  if (at < to) for (const item of readLogEntries(file, at, to)) out.push(item)
  return out
}

/** Entries of a log from byte `from` on, each with its own byte range. Only
 *  that part of the file is read. */
export function readLogEntries(file: string, from = 0, to = Infinity): LogItem[] {
  validateRange(from, to, true)
  const start = from
  let buf: Buffer
  let fd: number | undefined
  try {
    fd = fs.openSync(file, 'r')
    const available = fs.fstatSync(fd).size
    if (start > available || (Number.isFinite(to) && to > available))
      throw new Error('Conversation journal no longer contains the requested range')
    const size = Math.min(available, to)
    buf = Buffer.alloc(Math.max(0, size - start))
    let read = 0
    while (read < buf.length) {
      const count = fs.readSync(fd, buf, read, buf.length - read, start + read)
      if (!count) throw new Error(`Conversation journal ended before byte ${start + buf.length}`)
      read += count
    }
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
  const out: LogItem[] = []
  let pos = 0
  while (pos < buf.length) {
    const nl = buf.indexOf(0x0a, pos)
    if (nl < 0) break // torn last line
    const line = buf.subarray(pos, nl).toString('utf8')
    if (line.trim()) {
      out.push({ entry: JSON.parse(line) as JsonlEntry, offset: start + pos, end: start + nl + 1 })
    }
    pos = nl + 1
  }
  return out
}

function validateRange(from: number, to: number, openEnd = false): void {
  if (
    !Number.isSafeInteger(from) ||
    from < 0 ||
    (!(openEnd && to === Infinity) && (!Number.isSafeInteger(to) || to < from))
  )
    throw new Error('Invalid conversation journal byte range')
}

/** Number of lines that end before byte `offset` (the line number there). */
export function lineCountBefore(file: string, offset: number): number {
  let count = 0
  let fd: number | undefined
  try {
    fd = fs.openSync(file, 'r')
    const buf = Buffer.allocUnsafe(SCAN_CHUNK)
    for (let pos = 0; pos < offset;) {
      const n = fs.readSync(fd, buf, 0, Math.min(SCAN_CHUNK, offset - pos), pos)
      if (n === 0) break
      for (let i = buf.indexOf(10, 0); i !== -1 && i < n; i = buf.indexOf(10, i + 1)) count++
      pos += n
    }
  } catch {
    /* no log */
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
  return count
}

const COPY_CHUNK = 64 * 1024

/** Read a transcript with any single-engine sidecar switches interleaved at their
 *  exact byte boundaries (offsets stay native-file offsets for cursor math). */
export function readLogEntriesWithSwitches(
  file: string,
  from = 0,
  to = Infinity,
  switchesSource: string = file,
): LogItem[] {
  const base = readLogEntries(file, from, to)
  const switches = readSingleEngineSwitches(switchesSource).filter((s) => s.afterByte >= from && s.afterByte <= to)
  if (switches.length === 0) return base
  const out: LogItem[] = []
  let idx = 0
  for (const item of base) {
    while (idx < switches.length && switches[idx]!.afterByte <= item.offset) {
      const sw = switches[idx++]!
      out.push({ entry: sw.entry, offset: sw.afterByte, end: sw.afterByte })
    }
    out.push(item)
  }
  while (idx < switches.length) {
    const sw = switches[idx++]!
    out.push({ entry: sw.entry, offset: sw.afterByte, end: sw.afterByte })
  }
  return out
}

function copyRange(srcFd: number, dstFd: number, from: number, to: number, buf: Buffer): void {
  let pos = from
  while (pos < to) {
    const len = Math.min(buf.length, to - pos)
    const n = fs.readSync(srcFd, buf, 0, len, pos)
    if (n <= 0) throw new Error('Chat transcript shrank while it was copied')
    let written = 0
    while (written < n) written += fs.writeSync(dstFd, buf, written, n - written)
    pos += n
  }
}

function writeSeedWithSwitches(file: string, source: string, switches: readonly SingleEngineSwitchRecord[]): number {
  const srcFd = fs.openSync(source, 'r')
  const dstFd = fs.openSync(file, 'w', 0o600)
  const buf = Buffer.allocUnsafe(COPY_CHUNK)
  try {
    const baseEnd = wholeLinesEndOf(srcFd)
    let cursor = 0
    let extra = 0
    for (const sw of switches) {
      const cut = Math.max(cursor, Math.min(sw.afterByte, baseEnd))
      if (cut > cursor) copyRange(srcFd, dstFd, cursor, cut, buf)
      const line = Buffer.from(`${JSON.stringify(sw.entry)}\n`, 'utf8')
      let written = 0
      while (written < line.length) written += fs.writeSync(dstFd, line, written, line.length - written)
      extra += line.length
      cursor = cut
    }
    if (cursor < baseEnd) copyRange(srcFd, dstFd, cursor, baseEnd, buf)
    fs.chmodSync(file, 0o600)
    return extra
  } finally {
    fs.closeSync(dstFd)
    fs.closeSync(srcFd)
  }
}

/** First segment of a conversation that becomes multi-engine: the log starts
 *  as a byte copy of the chat's transcript so far (plus any single-engine
 *  switch markers recorded in its sidecar). Returns extra bytes inserted. */
export function seedUnifiedLog(file: string, source: string, switchesSource: string = source): number {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const switches = readSingleEngineSwitches(switchesSource)
  // Built aside and renamed: a failed copy leaves no log behind, and only a
  // transcript that does not exist means an empty chat. Any other failure
  // (unreadable source, full disk) refuses the switch.
  const staged = `${file}.${process.pid}.seed`
  try {
    if (switches.length > 0 && fs.existsSync(source)) {
      const extra = writeSeedWithSwitches(staged, source, switches)
      fs.renameSync(staged, file)
      return extra
    }
    try {
      // A file copy, not a read into memory: the chat so far can be hundreds of MB.
      fs.copyFileSync(source, staged)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || fs.existsSync(source)) throw error
      /* an empty chat has no transcript yet */
      fs.writeFileSync(staged, '', { mode: 0o600 })
    }
    fs.chmodSync(staged, 0o600)
    // A torn last line (process killed mid-write) is dropped, not copied.
    const fd = fs.openSync(staged, 'r+')
    try {
      const keep = wholeLinesEndOf(fd)
      if (keep < fs.fstatSync(fd).size) fs.ftruncateSync(fd, keep)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(staged, file)
  } catch (error) {
    fs.rmSync(staged, { force: true })
    throw error
  }
  return 0
}

/** Byte where the whole lines of `file` end (a torn last line excluded); 0
 *  when there is no file. A position a reader of the file has reached. */
export function wholeLinesEnd(file: string, required = false): number {
  let fd: number | undefined
  try {
    fd = fs.openSync(file, 'r')
    return wholeLinesEndOf(fd)
  } catch (error) {
    if (!required && (error as NodeJS.ErrnoException).code === 'ENOENT') return 0
    throw error
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

function wholeLinesEndOf(fd: number): number {
  const buf = Buffer.allocUnsafe(SCAN_CHUNK)
  for (let pos = fs.fstatSync(fd).size; pos > 0;) {
    const len = Math.min(SCAN_CHUNK, pos)
    pos -= len
    let read = 0
    while (read < len) {
      const n = fs.readSync(fd, buf, read, len - read, pos + read)
      if (!n) throw new Error('Conversation journal changed during final boundary read')
      read += n
    }
    const nl = buf.subarray(0, len).lastIndexOf(10)
    if (nl !== -1) return pos + nl + 1
  }
  return 0
}
