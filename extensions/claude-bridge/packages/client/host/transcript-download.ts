import type { ClientMessage } from '@kamin/bridge-contracts/client-frames'
import { byteLength, transcriptStorage, type DownloadFile } from './transcript-storage.js'

export interface DownloadResult { error?: string }

export const DOWNLOAD_TIMEOUT_MS = 30_000

type Frame = { transferId?: unknown; total?: number; sent?: number }
interface Flow { pause(): void; resume(): void }

interface Transfer {
  id: string
  file: DownloadFile
  flow?: Flow | undefined
  paused: boolean
  ended: boolean
  bytes: number
  sent: number
  total?: number
  error?: string
  timer: ReturnType<typeof setTimeout>
  resolve(result: DownloadResult): void
}

// The destination is never opened for writing. Only a complete, closed file
// can replace it. Server-provided file names never choose a local path.
export class TranscriptDownload {
  private active: Transfer | null = null

  constructor(
    private readonly send: (msg: ClientMessage) => void,
    private readonly progress: (p: { received: number; total: number }) => void,
    private readonly options: { timeoutMs?: number; mintId?: () => string } = {},
  ) {}

  /** Fails a transfer that hears nothing for the timeout; every frame rearms it. */
  private watchdog(transfer: () => Transfer): ReturnType<typeof setTimeout> {
    return setTimeout(() => this.fail(transfer(), 'No response from the server or file writer'), this.options.timeoutMs ?? DOWNLOAD_TIMEOUT_MS)
  }

  private rearm(t: Transfer): void {
    clearTimeout(t.timer)
    t.timer = this.watchdog(() => t)
  }

  request(target: string, agentId?: string, flow?: Flow): Promise<DownloadResult> {
    if (this.active) return Promise.resolve({ error: 'Another transcript download is already in progress' })
    const id = this.options.mintId?.() ?? transcriptStorage().randomId()
    return new Promise(resolve => {
      const file = transcriptStorage().download(target)
      const { stream } = file
      const timer = this.watchdog(() => t)
      const t: Transfer = { id, file, flow, timer, resolve,
        bytes: 0, sent: 0, paused: false, ended: false }
      this.active = t
      stream.on('drain', () => this.resume(t))
      stream.once('error', error => this.fail(t, error.message))
      stream.once('close', () => { void this.closed(t) })
      try { this.send({ type: 'jsonl:download-request', ...(agentId !== undefined ? { agentId } : {}), transferId: id }) }
      catch (error) { this.fail(t, String(error)) }
    })
  }

  private current(frame: Frame): Transfer | undefined {
    const t = this.active
    if (!t || t.error || t.ended) return
    // Older servers omit the id. Never accept a mismatched one.
    if (frame.transferId === undefined || frame.transferId === t.id) return t
  }

  response(frame: Frame & { content: string | null; fileName?: string | null; error?: string }): void {
    const t = this.current(frame)
    if (!t) return
    if (frame.error || !frame.content || typeof frame.content !== 'string') return this.fail(t, frame.error || 'No content')
    if (t.total !== undefined) return this.fail(t, 'Unexpected single-frame response')
    t.ended = true
    t.bytes = byteLength(frame.content)
    t.file.stream.end(frame.content)
  }

  begin(frame: Frame): void {
    const t = this.current(frame)
    if (!t) return
    if (t.total !== undefined || !Number.isSafeInteger(frame.total) || frame.total! <= 0)
      return this.fail(t, 'Invalid transcript size or duplicate start')
    t.total = frame.total!
    this.rearm(t)
    this.progress({ received: 0, total: t.total })
  }

  chunk(frame: Frame & { chunk?: string }): void {
    const t = this.current(frame)
    if (!t) return
    if (!t.total || typeof frame.chunk !== 'string' || (frame.total !== undefined && frame.total !== t.total))
      return this.fail(t, 'Invalid transcript chunk')
    const bytes = new TextEncoder().encode(frame.chunk)
    t.bytes += bytes.length
    // sent counts source bytes. StringDecoder may still hold up to three
    // bytes of a UTF-8 character until the next frame.
    const sent = frame.sent ?? t.bytes
    if (!Number.isSafeInteger(sent) || sent <= t.sent || sent > t.total || sent < t.bytes || sent - t.bytes > 3)
      return this.fail(t, 'Invalid transcript offset')
    t.sent = sent
    this.rearm(t)
    if (!t.file.stream.write(bytes) && !t.paused && t.flow) {
      t.paused = true
      t.flow.pause()
    }
    this.progress({ received: sent, total: t.total })
  }

  end(frame: Frame & { fileName?: string | null }): void {
    const t = this.current(frame)
    if (!t) return
    if (!t.total || t.bytes !== t.total || (frame.total !== undefined && frame.total !== t.total) ||
        (frame.sent !== undefined && frame.sent !== t.total)) return this.fail(t, 'Incomplete transcript')
    t.ended = true
    t.file.stream.end()
  }

  dispose(): void {
    if (this.active && !this.active.ended) this.fail(this.active, 'The connection closed during the download')
  }

  private resume(t: Transfer): void {
    if (t.paused) {
      t.paused = false
      t.flow?.resume()
    }
  }

  private fail(t: Transfer, error: string): void {
    t.error ??= error
    t.file.stream.destroy()
  }

  private async closed(t: Transfer): Promise<void> {
    clearTimeout(t.timer)
    this.resume(t)
    const result = await t.file.finish(t.bytes, t.error)
    this.active = null
    t.resolve(result)
  }
}
