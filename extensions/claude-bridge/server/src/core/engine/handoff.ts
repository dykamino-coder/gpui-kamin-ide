// ============================================================================
// The conversation so far, as text for an engine that joins it.
//
// A conversation can move between engines inside one chat (conversation/
// manifest.ts). A segment that starts a new native session gets the whole
// conversation as a hidden block in its first user turn — not in its system
// prompt: the session context stays exactly what a fresh chat gets (the
// provider's prompt cache stays valid), and no command-line argument carries
// the history (Linux caps one argument at 128 KiB, MAX_ARG_STRLEN). The block
// is built from Bridge's normalized transcript: user and assistant messages in
// full, tool calls and results cut like the Bridge Console shows them,
// thinking and sub-agent side chains left out.
//
// No model is called: the switch must not wait for one (owner, 2026-11-12).
// A conversation over the budget keeps its newest turns verbatim and lists
// the user's earlier requests; a rolling summary replaces that list in a
// follow-up change.
// ============================================================================

import fs from 'node:fs'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { restoreHistoryMessage } from '../pty/message-file'
import { LongWork } from '../utils/long-work'
import type { Handoff, HandoffSource } from './handoff-source'
import { fromDigest } from './handoff-text'
import { TurnDigest } from './turn-digest'

/** History budget in UTF-8 bytes (~12-20k tokens; Cyrillic or CJK text takes
 *  2-3 bytes a character, so a character budget would not bound the size). */
export const HANDOFF_BUDGET_BYTES = 64_000

/** Whole-block budget in bytes (frame, history and note). */
function blockBudget(options: { budgetBytes?: number }): number {
  return options.budgetBytes ?? HANDOFF_BUDGET_BYTES
}

/** The hidden block a joining engine gets with its first user turn; null for
 *  a conversation without turns. At most `budgetBytes` UTF-8 bytes. */
export function buildHandoff(
  entries: readonly JsonlEntry[],
  source: HandoffSource,
  options: { budgetBytes?: number } = {},
): Handoff | null {
  const budget = blockBudget(options)
  const d = new TurnDigest(budget)
  entries.forEach((e, line) => d.add(restoreHistoryMessage(e, source.messageFileRoots), line))
  return fromDigest(d.finish(), source, budget)
}

/** Lines of a transcript handed to the digest per event-loop turn. */
const READ_CHUNK_BYTES = 1024 * 1024

/**
 * `buildHandoff` of a transcript file, read in chunks with the event loop
 * free between them: a long conversation is neither held in memory nor parsed
 * in one blocking pass (a shared server answers every other user meanwhile).
 * A missing file is an empty conversation; a torn line is skipped. Reads the
 * whole log: a switch uses the conversation digest (transcript-digest.ts),
 * which reads only what was appended since its last checkpoint.
 */
export async function readHandoff(
  file: string,
  source: HandoffSource,
  options: {
    budgetBytes?: number
    /** Byte offset of the first line to read (a delta: what came after it). */
    from?: number
    /** Exclusive byte boundary captured by the switch plan. */
    to?: number
    /** Log line number of the line at `from` (the note points by line). */
    firstLine?: number
    /** Entries left out (the joining session's own, continuation.ts foreignTo). */
    skip?: (entry: JsonlEntry) => boolean
  } = {},
): Promise<Handoff | null> {
  const budget = blockBudget(options)
  const d = new TurnDigest(budget)
  let fh: fs.promises.FileHandle
  try {
    fh = await fs.promises.open(file, 'r')
  } catch {
    return fromDigest(d.finish(), source, budget)
  }
  try {
    const [buf, work] = [Buffer.allocUnsafe(READ_CHUNK_BYTES), new LongWork()]
    let pos = options.from ?? 0
    let carry: Buffer[] = []
    let line = options.firstLine ?? 0
    const take = (raw: Buffer) => {
      const n = line++
      const text = raw.toString('utf8')
      if (!text.trim()) return
      try {
        const entry = JSON.parse(text) as JsonlEntry
        if (!options.skip?.(entry)) d.add(restoreHistoryMessage(entry, source.messageFileRoots), n)
      } catch {
        /* torn line */
      }
    }
    while (pos < (options.to ?? Infinity)) {
      const length = Math.min(READ_CHUNK_BYTES, (options.to ?? Infinity) - pos)
      const { bytesRead } = await fh.read(buf, 0, length, pos)
      if (bytesRead === 0) break
      pos += bytesRead
      let from = 0
      for (let nl = buf.indexOf(10, 0); nl !== -1 && nl < bytesRead; nl = buf.indexOf(10, from)) {
        const piece = buf.subarray(from, nl)
        take(carry.length ? Buffer.concat([...carry, piece]) : piece)
        carry = []
        from = nl + 1
        if (work.over()) await work.pause()
      }
      if (from < bytesRead) carry.push(Buffer.from(buf.subarray(from, bytesRead)))
    }
    if (carry.length) take(Buffer.concat(carry))
  } finally {
    await fh.close()
  }
  return fromDigest(d.finish(), source, budget)
}
