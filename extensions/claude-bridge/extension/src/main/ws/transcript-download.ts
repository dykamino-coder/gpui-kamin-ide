import { randomUUID } from 'crypto'

// One transcript download per connection. The request carries a transfer id
// the server echoes on every frame of its answer, so frames of an earlier
// transfer (one that timed out) never land in a later one; a server that does
// not echo it is served as before. The chunks are joined once at the end, a
// transfer larger than one string can hold fails instead of crashing the host,
// and nothing of a transfer is kept once it has ended either way.

export interface DownloadResult {
  content: string | null
  fileName: string | null
  error?: string
}

/** V8's longest string: a download is materialised as one. */
export const MAX_DOWNLOAD_CHARS = 2 ** 29 - 24
export const DOWNLOAD_TIMEOUT_MS = 30_000

interface Transfer {
  id: string
  resolve: (result: DownloadResult) => void
  timer: ReturnType<typeof setTimeout>
  parts: string[] | null
  chars: number
}

type Frame = { transferId?: unknown }

export class TranscriptDownload {
  private active: Transfer | null = null
  private readonly timeoutMs: number
  private readonly maxChars: number
  private readonly mintId: () => string

  constructor(
    private readonly send: (msg: Record<string, unknown>) => void,
    private readonly progress: (p: { received: number; total: number }) => void,
    options: { timeoutMs?: number; maxChars?: number; mintId?: () => string } = {},
  ) {
    this.timeoutMs = options.timeoutMs ?? DOWNLOAD_TIMEOUT_MS
    this.maxChars = options.maxChars ?? MAX_DOWNLOAD_CHARS
    this.mintId = options.mintId ?? randomUUID
  }

  /** Characters held for the running transfer (0 when none runs). */
  get heldChars(): number {
    return this.active?.chars ?? 0
  }

  request(agentId?: string): Promise<DownloadResult> {
    if (this.active)
      return Promise.resolve({ content: null, fileName: null, error: 'Another transcript download is already in progress' })
    return new Promise((resolve) => {
      const id = this.mintId()
      // If this fires, the answer never came at all: the transport is fast
      // (36MB in ~2s), so a timeout means a fault, not a slow file.
      const timer = setTimeout(() => {
        this.finish(id, {
          content: null,
          fileName: null,
          error: `No response from the server (${Math.round(this.timeoutMs / 1000)}s) — the session may have no active JSONL watcher`,
        })
      }, this.timeoutMs)
      this.active = { id, resolve, timer, parts: null, chars: 0 }
      this.send({ type: 'jsonl:download-request', agentId, transferId: id })
    })
  }

  /** The frame belongs to the running transfer: its id, or no id (an older server). */
  private current(frame: Frame): Transfer | null {
    const t = this.active
    if (!t) return null
    return frame.transferId === undefined || frame.transferId === t.id ? t : null
  }

  response(frame: Frame & DownloadResult): void {
    const t = this.current(frame)
    if (t) this.finish(t.id, { content: frame.content ?? null, fileName: frame.fileName ?? null, ...(frame.error ? { error: frame.error } : {}) })
  }

  begin(frame: Frame & { total?: number }): void {
    const t = this.current(frame)
    if (!t) return
    t.parts = []
    t.chars = 0
    this.progress({ received: 0, total: Number(frame.total) || 0 })
  }

  chunk(frame: Frame & { chunk?: string; sent?: number; total?: number }): void {
    const t = this.current(frame)
    if (!t?.parts || typeof frame.chunk !== 'string') return
    t.chars += frame.chunk.length
    if (t.chars > this.maxChars) {
      this.finish(t.id, {
        content: null,
        fileName: null,
        error: `The transcript is too large to download in one piece (over ${Math.floor(this.maxChars / 2 ** 20)} M characters)`,
      })
      return
    }
    t.parts.push(frame.chunk)
    this.progress({ received: Number(frame.sent) || 0, total: Number(frame.total) || 0 })
  }

  end(frame: Frame & { fileName?: string | null }): void {
    const t = this.current(frame)
    if (!t) return
    this.finish(t.id, { content: t.parts ? t.parts.join('') : null, fileName: frame.fileName ?? null })
  }

  /** The connection is going away: the running transfer ends with an error. */
  dispose(): void {
    if (this.active) this.finish(this.active.id, { content: null, fileName: null, error: 'The connection closed during the download' })
  }

  private finish(id: string, result: DownloadResult): void {
    const t = this.active
    if (!t || t.id !== id) return
    clearTimeout(t.timer)
    this.active = null // parts go with it
    t.resolve(result)
  }
}
