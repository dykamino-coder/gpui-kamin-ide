// ============================================================================
// Anthropic SSE parser — incremental, chunk-safe.
// Splits buffer on `\n\n` event boundaries, decodes `event:` + `data:` lines,
// JSON-parses data payloads. Tolerates malformed events (skip + log) and
// chunks split mid-record (buffers leftover until next push).
// ============================================================================

export type AnthropicSseEvent =
  | { type: 'message_start'; message: { id: string; model: string; role: 'assistant'; usage: AnthropicUsage } }
  | { type: 'content_block_start'; index: number; content_block: AnthropicContentBlockStart }
  | { type: 'content_block_delta'; index: number; delta: AnthropicContentDelta }
  | { type: 'content_block_stop'; index: number }
  | {
      type: 'message_delta'
      delta: { stop_reason: string | null; stop_sequence: string | null }
      usage: AnthropicUsage
    }
  | { type: 'message_stop' }
  | { type: 'ping' }
  | { type: 'error'; error: { type: string; message: string } }
  | { type: 'unknown'; raw: string }

export interface AnthropicUsage {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number }
  speed?: string | null
}

export type AnthropicContentBlockStart =
  | { type: 'text'; text: string }
  | { type: 'thinking'; thinking: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'redacted_thinking'; data: string }

export type AnthropicContentDelta =
  | { type: 'text_delta'; text: string }
  | { type: 'thinking_delta'; thinking: string }
  | { type: 'input_json_delta'; partial_json: string }
  | { type: 'signature_delta'; signature: string }

/** The longest unfinished event the projection keeps, in UTF-16 units (what
 *  the buffer really holds). Anthropic events are far smaller; a stream that
 *  never ends an event must not grow the server's memory with it. */
export const MAX_SSE_EVENT_LENGTH = 8 * 1024 * 1024

export class SseStreamParser {
  private buf = ''
  /** Start of the part of `buf` not yet searched for an event boundary. */
  private scanned = 0
  private failed = false

  constructor(private readonly maxEventLength: number = MAX_SSE_EVENT_LENGTH) {}

  /** An unfinished event outgrew the limit: the buffer was released and this
   *  parser returns nothing more. The raw stream is not affected. */
  get overflowed(): boolean {
    return this.failed
  }

  /** Push a raw chunk of bytes (already utf-8 decoded) and return whatever
   *  full events became available. Leftover (incomplete) data stays in buf. */
  push(chunk: string): AnthropicSseEvent[] {
    if (this.failed) return []
    this.buf += chunk
    const out: AnthropicSseEvent[] = []
    // Match the earliest blank line. Looking for LF pairs first can skip a
    // preceding CRLF pair in the same chunk and combine two JSON payloads.
    const boundary = /\r?\n\r?\n/g
    while (true) {
      // Only the new part can hold a boundary; step back over a boundary that
      // a chunk edge split (`\r\n\r\n` is four characters).
      boundary.lastIndex = Math.max(0, this.scanned - 3)
      const sep = boundary.exec(this.buf)
      if (!sep) {
        this.scanned = this.buf.length
        break
      }
      const block = this.buf.slice(0, sep.index)
      this.buf = this.buf.slice(boundary.lastIndex)
      this.scanned = 0
      const evt = this.parseBlock(block)
      if (evt) out.push(evt)
    }
    // A split separator can add up to three characters to a full event.
    const extra = this.buf.length - this.maxEventLength
    if (extra > 3 || (extra > 0 && !/^(?:\r?\n)?\r?$/.test(this.buf.slice(this.maxEventLength)))) {
      this.failed = true
      this.buf = ''
      this.scanned = 0
    }
    return out
  }

  /** Force flush — call on stream end. Any partial data at this point is
   *  considered malformed; we drop it. */
  end(): AnthropicSseEvent[] {
    if (!this.buf.trim()) return []
    const evt = this.parseBlock(this.buf)
    this.buf = ''
    this.scanned = 0
    return evt ? [evt] : []
  }

  private parseBlock(block: string): AnthropicSseEvent | null {
    if (!block.trim()) return null
    let eventName: string | null = null
    const dataLines: string[] = []
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim()
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).replace(/^\s/, ''))
      } else if (line.startsWith(':')) {
        // SSE comment, skip
      }
    }
    if (dataLines.length === 0) return null
    const dataStr = dataLines.join('\n')
    let payload: unknown
    try {
      payload = JSON.parse(dataStr)
    } catch {
      return { type: 'unknown', raw: `parse-error: ${dataStr.slice(0, 200)}` }
    }
    if (typeof payload !== 'object' || payload === null) {
      return { type: 'unknown', raw: dataStr.slice(0, 200) }
    }
    const p = payload as Record<string, unknown>
    const typeFromPayload = typeof p.type === 'string' ? p.type : eventName
    if (!typeFromPayload) return { type: 'unknown', raw: dataStr.slice(0, 200) }
    return p as unknown as AnthropicSseEvent
  }
}
