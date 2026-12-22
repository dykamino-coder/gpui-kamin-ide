/** Older Claude transcripts omit the engine. Never bill a malformed engine as Claude. */
export function lineEngine(line: { type?: unknown; subtype?: unknown; engine?: unknown } | null | undefined): string {
  if (line?.engine === undefined || line.engine === null) return 'claude'
  return typeof line.engine === 'string' && line.engine.trim() ? line.engine : 'unknown'
}
