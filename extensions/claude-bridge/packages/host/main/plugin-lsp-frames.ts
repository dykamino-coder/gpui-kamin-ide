import { isRecord } from '@kamin/bridge-contracts/is-record'
export type JsonRpcMessage = { jsonrpc?: string; id?: number | string; method?: string; params?: any; result?: any; error?: any }

export const LSP_MAX_HEADER_BYTES = 16 * 1024
export const LSP_MAX_CONTENT_BYTES = 16 * 1024 * 1024
export const LSP_MAX_STDOUT_BUFFER_BYTES = LSP_MAX_HEADER_BYTES + 4 + LSP_MAX_CONTENT_BYTES

function contentLength(header: string): number {
  const lengthHeaders = header.split('\r\n').filter(line => /^Content-Length\s*:/i.test(line))
  if (lengthHeaders.length !== 1) throw new Error('frame must contain exactly one Content-Length header')
  const value = lengthHeaders[0].slice(lengthHeaders[0].indexOf(':') + 1).trim()
  if (!/^\d+$/.test(value)) throw new Error('frame contains an invalid Content-Length header')
  const length = Number(value)
  if (!Number.isSafeInteger(length)) throw new Error('frame Content-Length is not a safe integer')
  if (length > LSP_MAX_CONTENT_BYTES) throw new Error(`frame Content-Length exceeded ${LSP_MAX_CONTENT_BYTES} bytes`)
  return length
}

const empty = Buffer.alloc(0)
const delimiter = '\r\n\r\n'

function validHeaderTail(data: Buffer): boolean {
  if (data.length <= LSP_MAX_HEADER_BYTES) return true
  for (let size = 3; size >= data.length - LSP_MAX_HEADER_BYTES; size--) {
    if (data.toString('latin1', data.length - size) === delimiter.slice(0, size)) return true
  }
  return false
}

/** Consume complete frames in place. Only retain bytes for an unfinished frame. */
export class LspFrameDecoder {
  private buffer: Buffer = empty
  private used = 0
  private bodyStart = 0
  private frameEnd = 0

  reset(): void {
    this.buffer = empty
    this.used = this.bodyStart = this.frameEnd = 0
  }

  private append(chunk: Buffer): Buffer {
    const size = this.used + chunk.length
    if (size > this.buffer.length) {
      const capacity = Math.min(LSP_MAX_STDOUT_BUFFER_BYTES, Math.max(size, this.used * 2, 256))
      const next = Buffer.allocUnsafe(capacity)
      this.buffer.copy(next, 0, 0, this.used)
      this.buffer = next
    }
    chunk.copy(this.buffer, this.used)
    this.used = size
    return this.buffer.subarray(0, size)
  }

  push(chunk: Buffer): JsonRpcMessage[] {
    if (chunk.length > LSP_MAX_STDOUT_BUFFER_BYTES - this.used) {
      throw new Error(`stdout buffer exceeded ${LSP_MAX_STDOUT_BUFFER_BYTES} bytes`)
    }
    const messages: JsonRpcMessage[] = []
    let searchFrom = Math.max(0, this.used - 3)
    let data = this.used ? this.append(chunk) : chunk
    while (data.length) {
      if (!this.frameEnd) {
        const marker = data.indexOf(delimiter, searchFrom)
        // At the header limit only a partial terminator may extend into the next chunk.
        if (marker > LSP_MAX_HEADER_BYTES || (marker < 0 && !validHeaderTail(data))) {
          throw new Error(`header exceeded ${LSP_MAX_HEADER_BYTES} bytes`)
        }
        if (marker < 0) break
        this.bodyStart = marker + delimiter.length
        this.frameEnd = this.bodyStart + contentLength(data.toString('ascii', 0, marker))
      }
      if (data.length < this.frameEnd) break
      const body = data.toString('utf8', this.bodyStart, this.frameEnd)
      data = data.subarray(this.frameEnd)
      this.reset()
      searchFrom = 0
      let message: unknown
      try { message = JSON.parse(body) } catch { throw new Error('frame body is not valid JSON') }
      if (!isRecord(message)) {
        throw new Error('frame body is not a JSON-RPC object')
      }
      messages.push(message as JsonRpcMessage)
    }
    if (data.length && !this.used) this.append(data)
    return messages
  }
}
