// Delivers a streamed answer to the CLI while the chat's live view observes it.
//
//  1. NEVER pause upstream for CLI backpressure: corporate proxies reset
//     stalled upstream connections. Upstream is read at full speed and CLI
//     delivery is buffered until drain, within a budget per answer and one for
//     the process; what would exceed them aborts only its own request.
//  2. The raw bytes reach the CLI verbatim, `:keepalive` comments included, so
//     its own activity tracking doesn't time the connection out.
//  3. No idle watchdog: a long thinking answer can be silent for >90 s, and
//     aborting it left the CLI a partial assistant entry and permanent 400s on
//     the next turn. TCP/TLS errors and Anthropic's heartbeat are relied on.
import type { Buffer } from 'node:buffer'
import { Readable } from 'node:stream'
import type { ReadableStream } from 'node:stream/web'
import { warnLog } from '../logging'
import type { MitmExchange } from './mitm-exchange'
import type { LiveView } from './mitm-live-view'
import { retirePool, retirePoolOnReset } from './upstream-pool'

const RESPONSE_LIMIT_BYTES = 16 * 1024 * 1024
const PROCESS_LIMIT_BYTES = 256 * 1024 * 1024
// Includes our queues AND writes accepted by res until their callbacks finish.
let processQueuedBytes = 0

export class SseDelivery {
  private readonly upstream: Readable
  private readonly signal: AbortSignal
  private queue: (Buffer | undefined)[] = []
  private head = 0
  private queuedBytes = 0
  private blocked = false
  /** The budget is given back and nothing more is written. */
  private released = false
  private failed = false
  // A clean finish must not hard-abort the live view when res emits close: that
  // can race the asynchronous tail. Interrupts still finalize partial entries.
  private completed = false

  constructor(
    private readonly x: MitmExchange,
    body: ReadableStream,
    private readonly live: LiveView,
  ) {
    const { res, abort } = x
    this.signal = abort.signal
    this.upstream = Readable.fromWeb(body)
    res.on('drain', this.flush)
    this.signal.addEventListener('abort', this.stopUpstream, { once: true })
    this.upstream.on('data', (chunk: Buffer) => this.take(chunk))
    this.upstream.on('end', () => this.finish())
    this.upstream.on('error', (err: Error) => this.fail(err))
    // A late async write to a dead CLI socket emits 'error' on res; without this
    // listener it becomes an uncaughtException gated on the benign allowlist.
    res.on('error', (err: Error) => warnLog('[mitm] res stream error', { error: err.message }))
    res.on('close', () => this.clientClosed())
    if (this.signal.aborted) this.stopUpstream()
  }

  private get over(): boolean {
    return this.released || this.x.res.destroyed || this.signal.aborted
  }

  private take(chunk: Buffer): void {
    if (this.over || this.x.res.writableEnded) return
    const tooLong = this.queuedBytes + chunk.length > RESPONSE_LIMIT_BYTES
    if (tooLong || processQueuedBytes + chunk.length > PROCESS_LIMIT_BYTES) {
      this.fail(this.limitError(chunk, tooLong))
      return
    }
    this.queuedBytes += chunk.length
    processQueuedBytes += chunk.length
    this.live.write(chunk)
    if (this.over) return
    if (this.blocked) this.queue.push(chunk)
    else this.write(chunk)
  }

  private limitError(chunk: Buffer, response: boolean): Error {
    const code = response ? 'MITM_RESPONSE_BUFFER_LIMIT' : 'MITM_GLOBAL_BUFFER_LIMIT'
    warnLog('[mitm] response buffer limit exceeded', {
      ...this.about,
      queuedBytes: this.queuedBytes,
      totalQueuedBytes: processQueuedBytes,
      chunkBytes: chunk.length,
      limitBytes: response ? RESPONSE_LIMIT_BYTES : PROCESS_LIMIT_BYTES,
      reason: code,
    })
    return Object.assign(new Error('MITM response buffer limit exceeded'), { code })
  }

  private write(chunk: Buffer): void {
    try {
      this.blocked = !this.x.res.write(chunk, () => {
        // close/abort releases the whole budget once; late write callbacks must
        // not subtract it again and let other sessions exceed the process limit.
        if (this.released) return
        this.queuedBytes -= chunk.length
        processQueuedBytes -= chunk.length
      })
    } catch (err) {
      this.fail(err as Error)
    }
  }

  private readonly flush = (): void => {
    if (this.over) return
    this.blocked = false
    while (this.head < this.queue.length && !this.blocked) {
      const chunk = this.queue[this.head]!
      this.queue[this.head++] = undefined
      this.write(chunk)
    }
    if (this.head === this.queue.length) {
      this.queue = []
      this.head = 0
    }
    this.endWhenDelivered()
  }

  private finish(): void {
    this.completed = true
    this.live.end()
    // Keep drain wired after upstream EOF; ending res before our queue drains
    // would silently truncate a successful response to a slow CLI.
    this.endWhenDelivered()
    // `teeEvents: 0` on a completed turn = parser/synth problem (#73); healthy
    // turns show hundreds of events.
    warnLog('[mitm][diag#73] SSE turn done', { ...this.about, teeBytes: this.live.bytes, teeEvents: this.live.events })
  }

  private endWhenDelivered(): void {
    const { res } = this.x
    if (!this.completed || this.head !== this.queue.length || this.released || res.writableEnded) return
    try {
      res.end()
    } catch (err) {
      this.fail(err as Error)
    }
  }

  private release(): void {
    if (this.released) return
    this.released = true
    processQueuedBytes -= this.queuedBytes
    this.queuedBytes = 0
    this.queue = []
    this.x.res.removeListener('drain', this.flush)
    this.signal.removeEventListener('abort', this.stopUpstream)
  }

  private readonly stopUpstream = (): void => {
    const { res } = this.x
    const reason = this.signal.reason as Error
    this.release()
    this.upstream.destroy(reason)
    // Upstream may already have ended while CLI delivery is still queued.
    if (!res.writableEnded && !res.destroyed) res.destroy(reason)
  }

  private fail(err: Error): void {
    if (this.failed) return
    this.failed = true
    const { res, abort, pool } = this.x
    warnLog('[mitm] upstream stream error', { ...this.about, error: err.message })
    // Recycle the pool so the next request opens a fresh socket instead of
    // reusing the reset one; finalize the live entry explicitly rather than
    // relying on the res.destroy → res-close chain.
    retirePoolOnReset(err, pool)
    abort.abort(err)
    this.live.abort('upstream-error', true)
    this.live.destroy(err)
    if (!res.writableEnded && !res.destroyed) res.destroy(err)
  }

  private clientClosed(): void {
    const { abort, pool } = this.x
    this.release()
    // `hard` only when the answer had NOT completed — a genuine mid-stream
    // interrupt. A normal turn-end also fires 'close' and must not latch the
    // live view off (that races its tail and truncates the answer).
    this.live.abort('client-closed', !this.completed)
    abort.abort()
    if (!this.upstream.destroyed) this.upstream.destroy()
    // Preserve fresh-pool recovery after a genuine client interrupt, but only
    // retire the generation this request used. Explicit upstream/budget errors
    // have their own handling above and must not trigger another retirement.
    if (!this.completed && (this.signal.reason as Error)?.name === 'AbortError') retirePool(pool, 'client-interrupt')
  }

  private get about() {
    return { session: this.x.opts.ptySessionId, generation: this.x.pool.generation }
  }
}
