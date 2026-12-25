// A compaction as a client follows it. The server marks the stream of the CLI's
// request for a summary (`__compaction`), without its text: the summary never
// becomes an answer. The last marker ends it, or the rows a compaction leaves in
// the transcript, when that marker is lost (a stop, a new connection).

export interface CompactionMarker {
  __compaction?: boolean | undefined
  __streaming?: boolean | undefined
  /** About how many tokens of the summary are written; absent when that is not known. */
  __compactionTokens?: number | undefined
}

export interface RunningCompaction {
  /** When this client saw it start (ms). */
  started: number
  /** About how many tokens of the summary are written; 0 until that is known. */
  tokens: number
}

/** The compaction after one more marker; undefined when it is over. */
export function compactionAfter(running: RunningCompaction | undefined, marker: CompactionMarker): RunningCompaction | undefined {
  if (!marker.__streaming) return undefined
  // The CLI's own report of a compaction has no count: the last one stays.
  const tokens = Math.max(running?.tokens ?? 0, marker.__compactionTokens ?? 0)
  return running?.tokens === tokens ? running : { started: running?.started ?? Date.now(), tokens }
}

/** A row that a finished compaction leaves in the transcript. */
export function endsCompaction(row: { type?: string | undefined; subtype?: string | undefined; isCompactSummary?: boolean | undefined }): boolean {
  return (row.type === 'system' && row.subtype === 'compact_boundary') || row.isCompactSummary === true
}
