// Exporting every transcript of a token from a Bridge server: the list, then
// each transcript in byte ranges. The size is frozen on the first response (a
// live chat keeps growing during export); a range that is longer than asked,
// one that ends early, or a size that shrinks fails that transcript, so an
// incomplete copy is never reported as a finished file. Where the bytes go is
// the host's (a file, a stream, memory).
import type { BridgeHttp, HttpAnswer, HttpResponse } from '../transport/http.js'
import { HTTP_ROUTES } from '../transport/http-routes.js'

export const TRANSCRIPTS_ROUTE = HTTP_ROUTES['dashboard.transcripts'].path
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
 *  `progress.size` is final once `ranges` is done. The transcript counts as
 *  exported only when the sink read `ranges` to its end without an error; an
 *  error the ranges or the sink throw fails this transcript, not the export. */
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
  const listed = await http.call('dashboard.transcripts', { headers }).catch((): HttpAnswer => ({ ok: false, status: 0, data: null }))
  if (!listed.ok) return { success: false, error: 'List failed (HTTP ' + listed.status + ')' }
  const { transcripts: items, unread } = (listed.data ?? {}) as { transcripts?: Transcript[]; unread?: number }
  if (!Array.isArray(items)) return { success: false, error: 'Invalid transcript list' }
  const seen = new Set<string>()
  const errors: string[] = []
  let done = 0
  for (const [fileIndex, item] of items.entries()) {
    if (!validTranscript(item) || seen.has(item.conversationId.toLowerCase())) {
      errors.push('Invalid or duplicate transcript at index ' + fileIndex)
      continue
    }
    const { conversationId, size } = item
    seen.add(conversationId.toLowerCase())
    const state: TranscriptProgress = { fileIndex, fileTotal: items.length, conversationId, size, bytes: 0 }
    const get: FetchRange = (offset, len) =>
      http.callResponse('dashboard.transcript', { params: { id: conversationId }, query: { offset, len }, headers, timeoutMs: 30000 })
    const error = await exportOne(state, transcriptRanges(state, get, report), sink)
    if (error) errors.push(conversationId + ': ' + error)
    else done += 1
    report({ ...state, fileIndex: fileIndex + 1 })
  }
  const problems = errors.length ? [errors.length + '/' + items.length + ' failed: ' + errors.slice(0, 3).join('; ')] : []
  // What the server could not list is missing from the copy just as what failed on the way.
  if (unread) problems.push('Some conversations may be missing: the server could not read ' + unread + ' of its folders or files')
  return problems.length ? { success: false, count: done, error: problems.join('. ') } : { success: true, count: done }
}

/** One transcript into `sink`: the error that failed it, or null when the
 *  sink read its ranges to their natural end and reported no error. A range
 *  that fails fails this transcript, whether the sink let the error through or
 *  swallowed it; a sink that threw or stopped early has not exported it. The
 *  ranges are closed in every case, so an open response body is released. */
async function exportOne(state: TranscriptProgress, ranges: AsyncGenerator<Uint8Array>, sink: TranscriptSink): Promise<string | null> {
  let finished = false
  let failure: unknown
  const watched: AsyncIterable<Uint8Array> = {
    [Symbol.asyncIterator]: () => ({
      next: async () => {
        try {
          const step = await ranges.next()
          if (step.done) finished = true
          return step
        } catch (error) {
          failure ??= error
          throw error
        }
      },
      return: async () => {
        await ranges.return(undefined)
        return { done: true, value: undefined }
      },
    }),
  }
  let result: { error?: string | undefined } | undefined
  try {
    result = await sink(state, watched)
  } catch (error) {
    failure ??= error
  } finally {
    await ranges.return(undefined).catch(() => {})
  }
  if (result?.error) return result.error
  if (failure !== undefined) return failure instanceof Error ? failure.message : String(failure)
  return finished ? null : 'The sink did not read the transcript to its end'
}
