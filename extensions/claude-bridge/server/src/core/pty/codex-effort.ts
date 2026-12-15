const REASONING_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'])

/** The pinned app-server accepts model-advertised effort strings. */
export function codexEffort(effort: unknown, supported?: readonly string[]): string | undefined {
  if (typeof effort !== 'string' || !/^[a-z0-9_-]{1,32}$/.test(effort)) return undefined
  if (supported?.length) {
    if (supported.includes(effort)) return effort
    // Older clients offered a Claude-style Max alias even on xhigh-only models.
    return effort === 'max' && supported.includes('xhigh') ? 'xhigh' : undefined
  }
  return REASONING_EFFORTS.has(effort) ? effort : undefined
}
