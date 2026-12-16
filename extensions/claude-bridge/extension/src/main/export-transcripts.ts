import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createServerHttp } from '../server-http'
import { TranscriptFile } from '@kamin/bridge-client/node'

const route = '/api/dashboard/transcripts'
const rangeSize = 4 * 1024 * 1024
interface Transcript { conversationId: string; size: number }
interface Progress extends Transcript { fileIndex: number; fileTotal: number; bytes: number }
type FetchRange = (offset: number, len: number) => Promise<Response>

function valid(item: Transcript): boolean {
  const id = item?.conversationId
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(id) &&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(id) && Number.isSafeInteger(item.size) && item.size >= 0
}

async function save(target: string, state: Progress, get: FetchRange, report: (p: Progress) => void) {
  const file = new TranscriptFile(target)
  async function* ranges() {
    // Freeze the size on the first response. A live chat can keep growing
    // during export. A truncated snapshot must never replace the last copy.
    do {
      const offset = state.bytes
      const len = offset === 0 ? rangeSize : Math.min(rangeSize, state.size - offset)
      const response = await get(offset, len)
      const reader = response.body?.getReader()
      try {
        if (!response.ok) throw new Error('HTTP ' + response.status + ' at offset ' + offset)
        const value = response.headers.get('x-total-size')
        if (value !== null) {
          const size = Number(value)
          if (!/^\d+$/.test(value) || !Number.isSafeInteger(size) || size < state.size)
            throw new Error('Transcript shrank or has an invalid size')
          if (!offset) state.size = size
        }
        const end = Math.min(state.size, offset + len)
        while (reader) {
          const part = await reader.read()
          if (part.done) break
          if (state.bytes + part.value.length > end) throw new Error('Oversized transcript range')
          state.bytes += part.value.length
          yield part.value
        }
        if (state.bytes !== end) throw new Error('Incomplete transcript range at offset ' + offset)
      } finally { await reader?.cancel() }
      if (state.bytes < state.size) report({ ...state })
    } while (state.bytes < state.size)
  }
  try {
    await pipeline(ranges(), file.stream)
    return file.finish(state.size)
  } catch (error) {
    return file.finish(state.size, error instanceof Error ? error.message : String(error))
  }
}

export async function exportTranscripts(serverUrl: string, token: string, dir: string, report: (p: Progress) => void) {
  const base = serverUrl.replace(/^ws(s?):\/\//i, 'http$1://').replace(/\/+$/, '')
  const http = createServerHttp(base, token, { pinned: true, maxBytes: 8 * 1024 * 1024 })
  const headers = { Authorization: 'Bearer ' + token }
  const listed = await http.serverFetch(route, { headers })
  if (!listed.ok) return { success: false, error: 'List failed (HTTP ' + listed.status + ')' }
  const items = (listed.data as { transcripts?: Transcript[] } | null)?.transcripts
  if (!Array.isArray(items)) return { success: false, error: 'Invalid transcript list' }

  const seen = new Set<string>()
  const errors: string[] = []
  for (const [fileIndex, item] of items.entries()) {
    if (!valid(item) || seen.has(item.conversationId.toLowerCase())) {
      errors.push('Invalid or duplicate transcript at index ' + fileIndex)
      continue
    }
    const { conversationId, size } = item
    seen.add(conversationId.toLowerCase())
    const state = { fileIndex, fileTotal: items.length, conversationId, size, bytes: 0 }
    const get: FetchRange = (offset, len) =>
      http.fetchResponse(route + '/' + conversationId + '?offset=' + offset + '&len=' + len, { headers }, 30000)
    const result = await save(path.join(dir, conversationId + '.jsonl'), state, get, report)
    if (result.error) errors.push(conversationId + ': ' + result.error)
    report({ ...state, fileIndex: fileIndex + 1 })
  }
  const count = items.length - errors.length
  return errors.length
    ? { success: false, dir, count, error: errors.length + '/' + items.length + ' failed: ' + errors.slice(0, 3).join('; ') }
    : { success: true, dir, count }
}
