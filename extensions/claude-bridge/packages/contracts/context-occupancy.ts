/** CTX always describes the full model window, independently of compaction policy. */
export function contextOccupancy(tokens: unknown, window: unknown): number | null {
  if (
    typeof tokens !== 'number' ||
    !Number.isSafeInteger(tokens) ||
    tokens < 0 ||
    typeof window !== 'number' ||
    !Number.isSafeInteger(window) ||
    window <= 0 ||
    tokens > window
  )
    return null
  return Math.round((tokens / window) * 100)
}
