// Durable index of a Claude transcript. Only its owner may use this while the
// CLI is stopped (nativeSerialized). A crash after append is recovered by
// reading the bytes after the last committed offset, including their UUIDs.
import fs from 'node:fs'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { isTurnEntry } from '../conversation/continuation'
import { estimateTokens } from './claude-tokens'
import { repairJsonlTail } from './jsonl-repair'
import { offChain } from '../conversation/unified-log'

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
  if (!isTurnEntry(e)) return
  const usage = e.message?.usage
  if (e.type === 'assistant' && usage && e.message?.model !== '<synthetic>')
    state.context =
      usage.input_tokens +
      (usage.cache_creation_input_tokens ?? 0) +
      (usage.cache_read_input_tokens ?? 0) +
      usage.output_tokens
  else state.context += estimateTokens(e.message?.content)
}

export function checkpointJournal(file: string, state: JournalCursor, appended: readonly JsonlEntry[] = []): void {
  for (const e of appended) accept(state, e)
  const stat = fs.statSync(file)
  state.pos = stat.size
  state.mtime = stat.mtimeMs
  const index = `${file}.bridge-sync.json`
  const tmp = `${index}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 })
  fs.renameSync(tmp, index)
}

export async function readJournalCursor(file: string): Promise<JournalCursor> {
  let stat = fs.statSync(file)
  let state: JournalCursor | undefined
  try {
    const saved = JSON.parse(fs.readFileSync(`${file}.bridge-sync.json`, 'utf8')) as JournalCursor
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
      if (!bytesRead) break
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
    // A killed writer may leave only a prefix of its last record. Never mark
    // that UUID as present or glue another record onto it.
    if (complete < stat.size) await fh.truncate(complete)
  } finally {
    await fh.close()
  }
  checkpointJournal(file, state)
  return state
}
