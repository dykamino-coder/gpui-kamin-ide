import { createHash, randomBytes } from 'node:crypto'
import type { Stats } from 'node:fs'

export type TranscriptStat = Pick<Stats, 'dev' | 'ino' | 'birthtimeMs' | 'size' | 'mtimeMs'>

// Retired readers can number in the thousands. Do not pin full Stats objects.
export function transcriptStat({ dev, ino, birthtimeMs, size, mtimeMs }: Stats): TranscriptStat {
  return { dev, ino, birthtimeMs, size, mtimeMs }
}

// Only an opaque revision crosses the wire. Appending must leave it unchanged.
export function subagentRevision(stat: TranscriptStat): string {
  return createHash('sha256').update([stat.dev, stat.ino, stat.birthtimeMs].join(':')).digest('hex').slice(0, 16)
}

export function rewrittenRevision(): string {
  return randomBytes(8).toString('hex')
}

export function replacedTranscript(before: TranscriptStat, after: TranscriptStat): boolean {
  if (before.ino && after.ino && (before.dev !== after.dev || before.ino !== after.ino)) return true
  if (before.birthtimeMs && after.birthtimeMs && before.birthtimeMs !== after.birthtimeMs) return true
  return after.size < before.size || (after.size === before.size && after.mtimeMs !== before.mtimeMs)
}
