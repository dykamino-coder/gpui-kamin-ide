export interface WarmSearchOptions {
  cwd: string
  timeoutMs: number
  /** Output bytes kept; the answer says `truncated` past it. */
  maxBytes?: number
  /** Output records (lines, or NUL-terminated paths) kept. */
  maxRecords?: number
  /** Opt in to NUL-delimited newest-first file paths (includes offset and lookahead). */
  newest?: number
  /** Answer with a JSON object a line: a matching line, with this many characters around its match. */
  snippet?: readonly [before: number, after: number]
  signal?: AbortSignal
  onProgress?: () => void
}

export interface WarmSearchResult {
  newest?: number
  stdout: Buffer
  stderr: string
  code: number
  truncated: boolean
  timedOut: boolean
}

/** The header line of an answer; `stdoutLen` raw bytes follow it. */
export interface Answer {
  newest?: number | null
  id: number
  progress?: boolean
  unsupported?: string
  code?: number
  stdoutLen: number
  stderr?: string
  truncated?: boolean
  timedOut?: boolean
  stdout?: Buffer
}

export function validAnswer(h: Answer, maxBytes = Infinity): boolean {
  if (!Number.isSafeInteger(h.stdoutLen) || h.stdoutLen < 0 || h.stdoutLen > maxBytes) return false
  if (h.newest != null && (!Number.isSafeInteger(h.newest) || h.newest <= 0)) return false
  if (h.stderr !== undefined && typeof h.stderr !== 'string') return false
  if (h.progress === true || h.unsupported !== undefined) return h.stdoutLen === 0 && h.code === undefined
  return Number.isInteger(h.code)
}
