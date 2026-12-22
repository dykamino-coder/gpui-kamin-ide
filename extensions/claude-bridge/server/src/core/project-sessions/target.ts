// Resolve a tool's (session_id, agent_id) arguments to one transcript file
// inside the caller's scope, plus the shared start-position logic of paged tools.

import type fsp from 'node:fs/promises'
import { ArgError, type Cursor } from './args'
import { projectEntry } from './message-files'
import { parseEntry } from './render'
import { isLineStart } from './line-reader'
import { lineIndex, seekLineStart, tailStart, totalLines } from './line-index'
import { locateSubagent, locateTranscript, resolveScope, type CallerContext, type TranscriptRef } from './scope'

export interface Target {
  ref: TranscriptRef
  file: string
  agentId: string | null
  self: boolean
  entry: typeof parseEntry
}

export async function resolveTarget(ctx: CallerContext, args: Record<string, unknown>): Promise<Target> {
  const scope = resolveScope(ctx)
  const ref = await locateTranscript(ctx, scope, args.session_id)
  const self = ctx.selfIds.includes(ref.conversationId)
  if (args.agent_id === undefined || args.agent_id === null || args.agent_id === '') {
    return { ref, file: ref.file, agentId: null, self, entry: (line) => projectEntry(line, ref.messageRoots) }
  }
  const file = await locateSubagent(ctx, ref, args.agent_id)
  return { ref, file, agentId: String(args.agent_id).replace(/^agent-/, ''), self, entry: parseEntry }
}

export interface StartPos {
  index: number
  byte: number
  offset: number
}

/** Where a paged read starts: an explicit cursor, the first of the last `tail`
 *  matching entries, `from_index`, or the beginning. `matches` decides which
 *  lines count toward `tail` (null = every line). `tail` and `from_index` seek
 *  through the file's sparse line index instead of reading it from the top. */
export async function startPosition(
  file: string,
  fh: fsp.FileHandle,
  cursor: Cursor | null,
  fromIndex: number | null,
  tail: number | null,
  matches: ((text: string | null) => boolean) | null,
  signal?: AbortSignal,
): Promise<StartPos | null> {
  signal?.throwIfAborted()
  if (cursor) {
    if (!(await isLineStart(fh, cursor.b))) throw new ArgError('cursor does not match this transcript')
    return { index: cursor.i, byte: cursor.b, offset: cursor.c }
  }
  const from = fromIndex ?? 0
  if (tail === null && from === 0) return { index: 0, byte: 0, offset: 0 }
  const idx = await lineIndex(file, fh, signal)
  if (tail !== null && matches) {
    const first = await tailStart(fh, idx, tail, matches, signal)
    return first ? { index: first.index, byte: first.start, offset: 0 } : null
  }
  const index = tail === null ? from : Math.max(0, totalLines(idx) - tail)
  const byte = await seekLineStart(fh, idx, index, signal)
  return byte === null ? null : { index, byte, offset: 0 }
}
