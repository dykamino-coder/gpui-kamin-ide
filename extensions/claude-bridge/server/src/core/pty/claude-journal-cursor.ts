// Durable index of a Claude transcript. Only its owner may use this while the
// CLI is stopped (nativeSerialized). A crash after append is recovered by
// reading the bytes after the last committed offset, including their UUIDs.
import fs from 'node:fs'
import { readIfPresent } from '../utils/file-state'
import path from 'node:path'
import { isUtf8 } from 'node:buffer'
import { writeFully } from '../utils/bounded-copy'
import { backUpTail, dropOldTails } from './repair-backups'
import { warnLog } from '../logging'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { asTurnEntry, isTurnEntry } from '../conversation/turn-entries'
import { estimateTokens } from './claude-tokens'
import { repairJsonlTail } from './jsonl-repair'
import { offChain } from '../conversation/log-read'
import { replaceFile } from '../utils/replace-file'

export interface JournalCursor {
  version: 1
  dev: number
  ino: number
  pos: number
  mtime: number
  uuids: string[]
  parent: string | null
  context: number
  facts: { cwd?: string; version?: string; gitBranch?: string; entrypoint?: string }
}

function accept(state: JournalCursor, e: JsonlEntry): void {
  if (typeof e.uuid === 'string') state.uuids.push(e.uuid)
  if (!offChain(e) && e.uuid) state.parent = e.uuid
  const envelope = e as JsonlEntry & { gitBranch?: string; entrypoint?: string }
  for (const key of ['cwd', 'version', 'gitBranch', 'entrypoint'] as const)
    if (typeof envelope[key] === 'string') state.facts[key] = envelope[key]
  const turn = asTurnEntry(e)
  if (!isTurnEntry(turn)) return
  const usage = turn.message?.usage
  if (turn.type === 'assistant' && usage && turn.message?.model !== '<synthetic>')
    state.context =
      usage.input_tokens +
      (usage.cache_creation_input_tokens ?? 0) +
      (usage.cache_read_input_tokens ?? 0) +
      usage.output_tokens
  else state.context += estimateTokens(turn.message?.content)
}

export function checkpointJournal(file: string, state: JournalCursor, appended: readonly JsonlEntry[] = []): void {
  for (const e of appended) accept(state, e)
  const stat = fs.statSync(file)
  state.pos = stat.size
  state.mtime = stat.mtimeMs
  replaceFile(`${file}.bridge-sync.json`, JSON.stringify(state))
}

export async function readJournalCursor(file: string): Promise<JournalCursor> {
  let stat = fs.statSync(file)
  let state: JournalCursor | undefined
  const raw = readIfPresent(() => fs.readFileSync(`${file}.bridge-sync.json`, 'utf8'))
  if (raw !== undefined)
    try {
      const saved = JSON.parse(raw) as JournalCursor
      if (
        saved.version === 1 &&
        saved.dev === stat.dev &&
        saved.ino === stat.ino &&
        saved.pos <= stat.size &&
        (saved.pos !== stat.size || saved.mtime === stat.mtimeMs) &&
        Array.isArray(saved.uuids) &&
        saved.uuids.every((id) => typeof id === 'string') &&
        saved.facts &&
        (saved.parent === null || typeof saved.parent === 'string') &&
        Number.isFinite(saved.context) &&
        saved.context >= 0 &&
        Number.isSafeInteger(saved.pos) &&
        saved.pos >= 0
      )
        state = saved
    } catch {
      /* no checkpoint yet, or a replaced transcript */
    }
  if (!state) {
    await repairJsonlTail(file)
    stat = fs.statSync(file)
    state = {
      version: 1,
      dev: stat.dev,
      ino: stat.ino,
      pos: 0,
      mtime: 0,
      uuids: [],
      parent: null,
      context: 0,
      facts: {},
    }
  }
  const fh = await fs.promises.open(file, 'r+')
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024)
    let pos = state.pos
    let complete = pos
    let carry = Buffer.alloc(0)
    while (pos < stat.size) {
      const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, stat.size - pos), pos)
      if (!bytesRead) throw new Error('Transcript ended before its recorded size')
      pos += bytesRead
      const chunk = Buffer.concat([carry, buf.subarray(0, bytesRead)])
      let start = 0
      for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
        try {
          accept(state, JSON.parse(chunk.toString('utf8', start, end)) as JsonlEntry)
        } catch {
          /* non-record */
        }
        complete += end + 1 - start
        start = end + 1
      }
      carry = Buffer.from(chunk.subarray(start))
    }
    if (carry.length) {
      const now = await fh.stat()
      if (now.ino !== stat.ino || now.size !== stat.size || now.mtimeMs !== stat.mtimeMs)
        throw new Error('Transcript changed while checking its last row')
      const last = finalRecord(carry)
      if (last) {
        await writeFully(fh, Buffer.from('\n'), complete + carry.length)
        accept(state, last)
      } else {
        if (!(await backUpTail(file, complete, carry))) throw new Error('Could not preserve incomplete transcript row')
        warnLog('Removing incomplete transcript row after backup', { file, complete })
        await fh.truncate(complete)
        await dropOldTails(file)
      }
      await fh.datasync()
    }
  } finally {
    await fh.close()
  }
  checkpointJournal(file, state)
  return state
}

// A missing newline does not by itself mean the last record is incomplete.
function finalRecord(bytes: Buffer): JsonlEntry | null {
  if (!isUtf8(bytes)) return null
  try {
    const row: unknown = JSON.parse(bytes.toString('utf8'))
    return row && typeof row === 'object' && !Array.isArray(row) ? (row as JsonlEntry) : null
  } catch {
    return null
  }
}

export async function appendJournal(file: string, lines: readonly JsonlEntry[], cursor?: JournalCursor) {
  if (!lines.length) return
  await fs.promises.mkdir(path.dirname(file), { recursive: true })
  const out = await fs.promises.open(file, cursor ? 'r+' : 'wx', 0o600)
  try {
    const stat = await out.stat()
    if (
      cursor &&
      (cursor.dev !== stat.dev || cursor.ino !== stat.ino || cursor.pos !== stat.size || cursor.mtime !== stat.mtimeMs)
    )
      throw new Error('Transcript changed after indexing. Retry synchronization.')
    let at = stat.size
    for (const row of lines) {
      const bytes = Buffer.from(JSON.stringify(row) + '\n')
      await writeFully(out, bytes, at)
      at += bytes.length
    }
    await out.datasync()
  } finally {
    await out.close()
  }
}
