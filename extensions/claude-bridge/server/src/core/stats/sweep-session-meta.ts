// What the session list shows of a chat without opening its transcript: the
// title, the context it fills and its compactions. Gathered line by line and
// carried from one sweep to the next in `session_tokens`.
import type { DuckDBConnection } from '@duckdb/node-api'
import type { CostState } from '@kamin/bridge-contracts/engine-cost-projection'
import { warnLog } from '../logging'
import type { TranscriptUserRow } from '@kamin/bridge-contracts/transcript-roles'
import { isIdeCachedTitle } from '../pty/session-title'
import { titleAskerAfter } from '../pty/title-author'

/** Enough of a first message to name a chat by. */
const FALLBACK_TITLE_CHARS = 60

const SQL_READ = `
  SELECT title, last_context, compact_boundaries, pre_boundary_snapshots FROM session_tokens WHERE session_id = ?
`

const SQL_SAVE = `
  UPDATE session_tokens
  SET title = COALESCE(?, title), last_context = ?, compact_boundaries = ?, pre_boundary_snapshots = ?,
      context_tokens = ?
  WHERE session_id = ?
`

interface MetaRow {
  title: string | null
  last_context: number | bigint | null
  compact_boundaries: number | bigint | null
  pre_boundary_snapshots: string | null
}

function snapshotsOf(stored: string | null): number[] {
  try {
    return JSON.parse(stored ?? '[]') as number[]
  } catch (error) {
    warnLog('jsonl-sweeper boundary metadata invalid', { error: error instanceof Error ? error.name : 'parse failed' })
    return []
  }
}

interface TitleRecord extends Omit<TranscriptUserRow, 'type'> {
  type?: unknown
  aiTitle?: unknown
  customTitle?: unknown
}

export class SessionMeta {
  /** The largest context since the last compaction. */
  context = 0
  private title: string | null = null
  private titleChanged = false
  private compactions = 0
  /** The context each compaction ended. */
  private snapshots: number[] = []

  /** `state` keeps where the title came from. */
  constructor(private readonly state: CostState) {}

  /** What the sweeps before this one gathered. */
  async load(db: DuckDBConnection, sessionId: string): Promise<this> {
    const row = ((await db.runAndReadAll(SQL_READ, [sessionId])).getRowObjects() as unknown as MetaRow[])[0]
    if (!row) return this
    this.title = row.title
    this.context = Number(row.last_context ?? 0)
    this.compactions = Number(row.compact_boundaries ?? 0)
    this.snapshots = snapshotsOf(row.pre_boundary_snapshots)
    return this
  }

  /** Part of the transaction that stores the rows read so far. */
  async save(db: DuckDBConnection, sessionId: string): Promise<void> {
    await db.run(SQL_SAVE, [
      this.titleChanged ? this.title : null,
      this.context,
      this.compactions,
      JSON.stringify(this.snapshots),
      this.snapshots.reduce((sum, size) => sum + size, this.context),
      sessionId,
    ])
  }

  /** Takes a title record; false when the record is none. A name the person
   *  gave wins over a generated one, and that over the first message. */
  takeTitle(record: TitleRecord): boolean {
    const { type, aiTitle, customTitle } = record
    this.state.titleAsker = titleAskerAfter(this.state.titleAsker, record as TranscriptUserRow)
    if (type === 'custom-title' && typeof customTitle === 'string' && customTitle) {
      this.rename(customTitle)
      this.state.titleSource = 'custom'
      return true
    }
    if (type !== 'ai-title' || typeof aiTitle !== 'string' || !aiTitle) return false
    const named = this.state.titleSource === 'custom' || this.state.titleAsker === 'other'
    if (!named && !isIdeCachedTitle(record)) {
      this.rename(aiTitle)
      this.state.titleSource = 'ai'
    }
    return true
  }

  /** The CLI names only longer chats: a short one is named by its first message. */
  nameByMessage(text: string): void {
    if (!this.title) this.rename(text.slice(0, FALLBACK_TITLE_CHARS).replace(/\s+/g, ' ').trim())
  }

  compacted(): void {
    this.compactions++
    if (this.context > 0) this.snapshots.push(this.context)
    this.context = 0
  }

  private rename(title: string): void {
    if (title === (this.title ?? '')) return
    this.title = title
    this.titleChanged = true
  }
}
