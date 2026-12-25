// An answer of the model API that is not an event stream: piped to the CLI as
// it is.
import { Buffer } from 'node:buffer'
import { Readable } from 'node:stream'
import type { ReadableStream } from 'node:stream/web'
import { warnLog } from '../logging'
import { isMessagesPost, isTokenCount, type MitmExchange } from './mitm-exchange'
import type { NativeMitmOptions } from './mitm-options'
import { retirePoolOnReset } from './upstream-pool'

const USAGE_BODY_LIMIT = 1024 * 1024

export function deliverPlain({ req, res, opts, abort, pool }: MitmExchange, body: ReadableStream): void {
  const src = Readable.fromWeb(body)
  if (opts.onUsage && isMessagesPost(req) && !isTokenCount(req)) countUsage(src, opts.onUsage)
  // pipe() auto-destroys res on source error, but an unhandled 'error' on
  // `src` would still throw; handle it + recycle the pool on a reset.
  src.on('error', (err: Error) => {
    retirePoolOnReset(err, pool)
    if (!res.writableEnded && !res.destroyed) res.destroy(err)
  })
  // A write to a dead CLI socket emits 'error' on res; without this listener it
  // becomes an uncaughtException.
  res.on('error', (err: Error) => warnLog('[mitm] res stream error (non-sse)', { error: err.message }))
  res.on('close', () => {
    abort.abort()
    if (!src.destroyed) src.destroy()
  })
  src.pipe(res)
}

/** Observe small non-streaming side-calls (titles, summaries) too. Bytes go on
 *  unchanged; an oversized answer still has its canonical JSONL usage. */
function countUsage(src: Readable, onUsage: NonNullable<NativeMitmOptions['onUsage']>): void {
  let chunks: Buffer[] = []
  let bytes = 0
  src.on('data', (chunk: Buffer) => {
    bytes += chunk.length
    if (bytes <= USAGE_BODY_LIMIT) chunks.push(chunk)
    else chunks = []
  })
  src.on('end', () => {
    if (bytes > USAGE_BODY_LIMIT) return
    try {
      const message = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if (message.type !== 'message' || typeof message.id !== 'string' || !message.usage) return
      onUsage({
        type: 'assistant',
        uuid: message.id,
        timestamp: new Date().toISOString(),
        parentUuid: null,
        isSidechain: true,
        __streaming: false,
        message: {
          id: message.id,
          role: 'assistant',
          model: String(message.model ?? ''),
          content: [],
          usage: message.usage,
        },
      })
    } catch {
      /* Accounting must never affect response delivery. */
    } finally {
      chunks = []
    }
  })
}

/** A /v1/messages POST that comes back non-SSE gives the CLI its full answer
 *  (→ JSONL → chat) but nothing to stream word by word (#73). The CLI's own
 *  non-streaming calls (title, quota, count_tokens) are no such case:
 *  `wantedSse` marks the true one. */
export function logMissingStream({ req, opts }: MitmExchange, status: number, contentType: string): void {
  if (!isMessagesPost(req) || isTokenCount(req)) return
  const accept = String(req.headers['accept'] ?? '')
  warnLog('[mitm][diag#73] non-SSE messages response', {
    status,
    contentType,
    url: req.url,
    wantedSse: accept.includes('text/event-stream'),
    accept: accept.slice(0, 48),
    session: opts.ptySessionId,
  })
}
