// Parse one event at a time for legacy SSE and streamable HTTP. Keep the
// current event only, even when a server sends hours of progress updates.
const MAX_EVENT_BYTES = 16 * 1024 * 1024

/** Where a stream can be resumed: its last event id and the server's `retry` delay. */
export interface SseCursor { id?: string; retryMs?: number }

export async function* sseEvents(response: Response, cursor?: SseCursor): AsyncGenerator<{ event: string; data: string }> {
  if (!response.body) throw new Error('Missing MCP event stream')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let line = ''
  let data = ''
  let event = ''
  let hasData = false
  let afterCR = false
  let size = 0
  let ended = false
  try {
    while (!ended) {
      const chunk = await reader.read()
      ended = chunk.done
      // Some POST responders close immediately after their final data line.
      const text = ended ? decoder.decode() + '\n\n' : decoder.decode(chunk.value, { stream: true })
      let start = 0
      for (const match of text.matchAll(/[\r\n]/g)) {
        const end = match.index
        const skip = afterCR && end === start && match[0] === '\n'
        afterCR = match[0] === '\r'
        const part = text.slice(start, end)
        start = end + 1
        if (skip) continue
        size += Buffer.byteLength(part) + 1
        if (size > MAX_EVENT_BYTES) throw new Error('MCP SSE event exceeds size limit')
        const field = line + part
        line = ''
        if (field === '') {
          if (hasData) yield { event: event || 'message', data }
          size = 0
          data = event = ''
          hasData = false
          continue
        }
        if (field.startsWith(':')) continue
        const colon = field.indexOf(':')
        const name = colon < 0 ? field : field.slice(0, colon)
        const value = colon < 0 ? '' : field.slice(colon + (field[colon + 1] === ' ' ? 2 : 1))
        if (name === 'event') event = value
        if (name === 'id' && cursor && !value.includes('\0')) cursor.id = value
        if (name === 'retry' && cursor && /^\d+$/.test(value)) cursor.retryMs = Number(value)
        if (name === 'data') {
          data += (hasData ? '\n' : '') + value
          hasData = true
        }
      }
      if (start < text.length) {
        afterCR = false
        const tail = text.slice(start)
        size += Buffer.byteLength(tail)
        if (size > MAX_EVENT_BYTES) throw new Error('MCP SSE event exceeds size limit')
        line += tail
      }
    }
  } finally {
    if (!ended) void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
