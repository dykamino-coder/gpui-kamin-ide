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
import { abandonedRanges } from '../conversation/active-history'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { restoreHistoryMessage } from '../pty/message-file'
import type { Handoff, HandoffSource } from './handoff-source'
import { fromDigest } from './handoff-text'
import { eachLine } from './log-lines'
import { LongWork } from '../utils/long-work'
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

/** The merged journal includes model changes between native rows. Fold them
 * in their merged order as they arrive, including any run of trailing changes. */
export async function handoffFromRows(
  rows: AsyncIterable<{ entry: JsonlEntry }>,
  source: HandoffSource,
): Promise<Handoff | null> {
  const digest = new TurnDigest(HANDOFF_BUDGET_BYTES)
  const work = new LongWork()
  let line = 0
  for await (const { entry } of rows) {
    digest.add(restoreHistoryMessage(entry, source.messageFileRoots), line++)
    if (work.over()) await work.pause()
  }
  return fromDigest(digest.finish(), source, HANDOFF_BUDGET_BYTES)
}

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
    let line = options.firstLine ?? 0
    const left = await abandonedRanges(file, options.to)
    let range = 0
    const take = (raw: Buffer, start: number) => {
      const n = line++
      while (range < left.length && start >= left[range]![1]) range++
      if (range < left.length && start >= left[range]![0]) return
      const text = raw.toString('utf8')
      if (!text.trim()) return
      try {
        const entry = JSON.parse(text) as JsonlEntry
        if (!options.skip?.(entry)) d.add(restoreHistoryMessage(entry, source.messageFileRoots), n)
      } catch {
        /* torn line */
      }
    }
    const tail = await eachLine(fh, options.from ?? 0, options.to ?? Infinity, take)
    if (tail.length) take(tail, Infinity)
  } finally {
    await fh.close()
  }
  return fromDigest(d.finish(), source, budget)
}
