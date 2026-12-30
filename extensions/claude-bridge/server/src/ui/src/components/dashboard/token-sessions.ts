// One user's chats on one engine filter, newest first, a page at a time. A list
// belongs to one filter: another filter makes another list, so an answer that
// comes late cannot reach the list shown now.

import { signal } from '@preact/signals'
import { callJson } from '../../services/http'
import { engineParam, type EngineFilterValue } from '../../signals/engine'

export interface SessionRow {
  sessionId: string
  title: string | null
  folder: string | null
  startedAt: string
  lastActivityAt: string
  /** Engines the chat ran on (both for a chat continued on the other one). */
  engines?: string[]
  userMessages: number
  assistantMessages: number
  compactCount: number
  inTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  outTokens: number
  contextTokens: number
  model: string | null
  jsonlAvailable: boolean
}

interface SessionsPage {
  sessions: SessionRow[]
  total?: number
  next?: string | null
  building?: { pct: number }
}

const PAGE = 200
/** How often to ask again while the server prepares its statistics. */
const BUILD_RETRY_MS = 3_000

export class TokenSessions {
  /** Null until the first page. */
  readonly rows = signal<SessionRow[] | null>(null)
  /** Every chat of the filter, not only the loaded ones. */
  readonly total = signal<number | null>(null)
  readonly loading = signal(true)
  readonly error = signal<string | null>(null)
  /** Percent of the one-time statistics build, while it runs. */
  readonly building = signal<number | null>(null)
  /** Where the next page starts; null after the last one. */
  readonly next = signal<string | null>(null)
  private readonly closed = new AbortController()
  private retry: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly tokenId: string,
    private readonly engine: EngineFilterValue,
  ) {}

  /** Loads the first page. */
  open(): void {
    void this.load(null)
  }

  /** "Show more": the page after the loaded ones. */
  more(): void {
    if (this.next.value && !this.loading.value) void this.load(this.next.value)
  }

  /** Deletes a chat on the server, with the chats that go with it. */
  async remove(sessionId: string): Promise<string | undefined> {
    if (this.loading.value || this.closed.signal.aborted) return
    this.loading.value = true
    try {
      const { removed, skipped, fileRemoved } = (await callJson('dashboard.session.delete', {
        params: { id: sessionId },
        query: { rmFile: 1 },
      })) as { removed: string[]; skipped?: number; fileRemoved?: boolean }
      if (!Array.isArray(removed) || !removed.includes(sessionId)) throw new Error('Missing deletion confirmation')
      const before = this.rows.value ?? []
      const kept = before.filter((row) => !removed.includes(row.sessionId))
      this.rows.value = kept
      if (this.total.value !== null) this.total.value -= before.length - kept.length
      this.loading.value = false
      if (skipped)
        return `The server skipped ${skipped} ${skipped === 1 ? 'transcript' : 'transcripts'}. Some files may remain.`
      if (fileRemoved !== true) return 'The server did not confirm removal of the transcript file.'
    } catch (error) {
      // A lost reply may follow a successful deletion. Refresh without repeating it.
      this.rows.value = null
      this.total.value = this.next.value = null
      if (!this.closed.signal.aborted) this.open()
      throw error
    }
  }

  close(): void {
    this.closed.abort()
    clearTimeout(this.retry)
  }

  private async load(before: string | null): Promise<void> {
    this.loading.value = true
    this.error.value = null
    try {
      const page = (await callJson('token.sessions', {
        params: { id: this.tokenId },
        query: {
          ...Object.fromEntries(new URLSearchParams(engineParam(this.engine))),
          limit: PAGE,
          before: before ?? undefined,
        },
        signal: this.closed.signal,
        timeoutMs: 15_000,
      })) as SessionsPage
      if (this.closed.signal.aborted) return
      this.building.value = page.building?.pct ?? null
      if (page.building) {
        this.retry = setTimeout(() => void this.load(before), BUILD_RETRY_MS)
        return
      }
      this.rows.value = before ? [...(this.rows.value ?? []), ...page.sessions] : page.sessions
      this.next.value = page.next ?? null
      this.total.value = page.total ?? page.sessions.length
    } catch (error) {
      if (this.closed.signal.aborted) return
      this.building.value = null
      this.error.value = String(error)
    }
    this.loading.value = false
  }
}
