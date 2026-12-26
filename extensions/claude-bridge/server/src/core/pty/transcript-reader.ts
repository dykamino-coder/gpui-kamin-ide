// Reads a chat's transcript on request (older pages, a download) without its
// session: a sleeping chat keeps this small value, not its stopped watcher.
import fsp from 'node:fs/promises'
import type { PtySession } from '../types/pty'
import type { SegmentIndex } from './segment-index-builder'

export interface TranscriptReader {
  getFilePath(): string | null
  segmentRange?(fromTs: string, toTs: string): Promise<{ lower: number; upper: number } | null>
  /** The parts of the file the chat left with /rewind, as far as they are known. */
  leftRanges?(): SegmentIndex['left']
}

/** Where a chat's transcript is read from while no session of it runs. */
export interface TranscriptSource {
  reader(): TranscriptReader | undefined
  /** The directory its long messages and attachments are restored from. */
  root?: string
  /** Earlier ids of the conversation: its subagents may be stored under them. */
  aliases?: string[]
}

/** The byte range between two segment boundaries; null when the index lacks one. */
export async function segmentRange(file: string | null, index: SegmentIndex | undefined, fromTs: string, toTs: string) {
  if (!file || !index) return null
  const lower = fromTs ? index.boundaries.find((b) => b.ts === fromTs)?.pos : 0
  const upper = toTs ? index.boundaries.find((b) => b.ts === toTs)?.pos : (await fsp.stat(file)).size
  if (lower === undefined || upper === undefined) return null
  return { lower, upper }
}

/** A reader of the transcript as it is now. */
export function detachedReader(file: string | null, index: SegmentIndex | undefined): TranscriptReader {
  return {
    getFilePath: () => file,
    segmentRange: (fromTs, toTs) => segmentRange(file, index, fromTs, toTs),
    leftRanges: () => index?.left,
  }
}

/** Values only: a closure over the session would keep the stopped one in memory. */
export function sessionTranscript(session: PtySession): TranscriptSource {
  const reader = session.jsonlWatcher?.detachedReader?.()
  return {
    reader: () => reader,
    root: session.conversation?.dir ?? session.settingsDir,
    aliases: session.conversationAliases,
  }
}
