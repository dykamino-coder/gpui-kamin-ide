/** Bookkeeping is identified only by the parsed, top-level record type. */
export function isTranscriptRecord(value: unknown): boolean {
  return value !== null && typeof value === 'object' && (value as { type?: unknown }).type !== 'file-history-snapshot'
}
