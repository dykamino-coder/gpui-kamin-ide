// Exporting every transcript of a token from a Bridge server: the list, then
// each transcript in byte ranges. The size is frozen on the first response (a
// live chat keeps growing during export); a range that is longer than asked,
// one that ends early, or a size that shrinks fails that transcript, so an
// incomplete copy is never reported as a finished file. Where the bytes go is
// the host's (a file, a stream, memory).
import type { BridgeHttp, HttpResponse } from '../transport/http.js'

export const TRANSCRIPTS_ROUTE = '/api/dashboard/transcripts'
export const TRANSCRIPT_RANGE_BYTES = 4 * 1024 * 1024

export interface Transcript {
  conversationId: string
  size: number
}
/** Where an export is; `bytes` of the current transcript, `size` frozen at its first range. */
export interface TranscriptProgress extends Transcript {
  fileIndex: number
  fileTotal: number
  bytes: number
}
export type FetchRange = (offset: number, len: number) => Promise<HttpResponse>

/** Takes one transcript's bytes. Resolves with the error that failed it, if any;
 *  `progress.size` is final once `ranges` is done. */
export type TranscriptSink = (progress: TranscriptProgress, ranges: AsyncIterable<Uint8Array>) => Promise<{ error?: string | undefined }>

/** A listed transcript a file may be named after (no reserved device names). */
export function validTranscript(item: Transcript): boolean {
  const id = item?.conversationId
  return (
    typeof id === 'string' &&
    /^[a-zA-Z0-9_-]{1,200}$/.test(id) &&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(id) &&
    Number.isSafeInteger(item.size) &&
    item.size >= 0
  )
}

/** The bytes of one transcript, range by range; `state` is updated as they come. */
export async function* transcriptRanges(state: TranscriptProgress, get: FetchRange, report: (progress: TranscriptProgress) => void): AsyncGenerator<Uint8Array> {
  do {
    const offset = state.bytes
    const len = offset === 0 ? TRANSCRIPT_RANGE_BYTES : Math.min(TRANSCRIPT_RANGE_BYTES, state.size - offset)
    const response = await get(offset, len)
    const reader = response.body?.getReader()
    try {
      if (!response.ok) throw new Error('HTTP ' + response.status + ' at offset ' + offset)
      const value = response.headers.get('x-total-size')
      if (value !== null) {
        const size = Number(value)
        if (!/^\d+$/.test(value) || !Number.isSafeInteger(size) || size < state.size) throw new Error('Transcript shrank or has an invalid size')
        if (!offset) state.size = size
      }
      const end = Math.min(state.size, offset + len)
      while (reader) {
        const part = await reader.read()
        if (part.done || !part.value) break
        if (state.bytes + part.value.length > end) throw new Error('Oversized transcript range')
        state.bytes += part.value.length
        yield part.value
      }
      if (state.bytes !== end) throw new Error('Incomplete transcript range at offset ' + offset)
    } finally {
      await reader?.cancel()
    }
    if (state.bytes < state.size) report({ ...state })
  } while (state.bytes < state.size)
}

export interface ExportResult {
  success: boolean
  count?: number
  error?: string
}

/** Every transcript of the token at `http`, each into `sink`; `report` hears the progress. */
export async function exportTranscripts(http: BridgeHttp, token: string, sink: TranscriptSink, report: (progress: TranscriptProgress) => void): Promise<ExportResult> {
  const headers = { Authorization: 'Bearer ' + token }
  const listed = await http.serverFetch(TRANSCRIPTS_ROUTE, { headers })
  if (!listed.ok) return { success: false, error: 'List failed (HTTP ' + listed.status + ')' }
  const items = (listed.data as { transcripts?: Transcript[] } | null)?.transcripts
  if (!Array.isArray(items)) return { success: false, error: 'Invalid transcript list' }
  const seen = new Set<string>()
  const errors: string[] = []
  for (const [fileIndex, item] of items.entries()) {
    if (!validTranscript(item) || seen.has(item.conversationId.toLowerCase())) {
      errors.push('Invalid or duplicate transcript at index ' + fileIndex)
      continue
    }
    const { conversationId, size } = item
    seen.add(conversationId.toLowerCase())
    const state: TranscriptProgress = { fileIndex, fileTotal: items.length, conversationId, size, bytes: 0 }
    const get: FetchRange = (offset, len) => http.fetchResponse(TRANSCRIPTS_ROUTE + '/' + conversationId + '?offset=' + offset + '&len=' + len, { headers }, 30000)
    const result = await sink(state, transcriptRanges(state, get, report))
    if (result.error) errors.push(conversationId + ': ' + result.error)
    report({ ...state, fileIndex: fileIndex + 1 })
  }
  const count = items.length - errors.length
  return errors.length ? { success: false, count, error: errors.length + '/' + items.length + ' failed: ' + errors.slice(0, 3).join('; ') } : { success: true, count }
}
