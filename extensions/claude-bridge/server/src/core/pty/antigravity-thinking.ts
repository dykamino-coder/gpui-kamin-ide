import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { isRecord } from '@kamin/bridge-contracts/is-record'

const MAX_STEP_BYTES = 4 * 1024 * 1024

const validConversation = /^[a-f0-9-]{36}$/i

function openConversation(appDir: string, nativeId: string) {
  if (!validConversation.test(nativeId)) return
  // The native writer may hold an exclusive lock. Optional UI metadata
  // must never stall the Bridge event loop while waiting for that writer.
  return new Database(path.join(appDir, 'conversations', nativeId + '.db'), {
    readonly: true,
    fileMustExist: true,
    timeout: 0,
  })
}

/** The native CortexStep protobuf (agy 1.5.20): planner_response=20,
 * thinking_duration=11 (google.protobuf.Duration). Keep at most two fields.
 * Tags, lengths and accepted durations all fit exactly in 32 bits. */
function fields(bytes: Buffer, first: number, second?: number): Map<number, Buffer | number> {
  const result = new Map<number, Buffer | number>()
  let at = 0
  const varint = () => {
    const head = bytes[at++]!
    if (head < 128) return head
    let value = head & 127
    for (let factor = 128; factor < 2 ** 70 && at < bytes.length; factor *= 128) {
      const byte = bytes[at++]!
      value += (byte & 127) * factor
      if (!(byte & 128)) return value
    }
    throw new Error('Invalid protobuf varint')
  }
  while (at < bytes.length) {
    const tag = varint()
    const field = tag >>> 3
    if (!field || tag > 0xffffffff) throw new Error('Invalid protobuf field')
    const wanted = field === first || field === second
    switch (tag & 7) {
      case 0: {
        const value = varint()
        if (wanted) result.set(field, value)
        break
      }
      case 2: {
        const size = varint()
        if (!Number.isSafeInteger(size) || size < 0 || size > bytes.length - at)
          throw new Error('Invalid protobuf size')
        if (wanted) result.set(field, bytes.subarray(at, at + size))
        at += size
        break
      }
      case 1:
        at += 8
        break
      case 5:
        at += 4
        break
      default:
        throw new Error('Unsupported protobuf wire type')
    }
    if (at > bytes.length) throw new Error('Truncated protobuf field')
  }
  return result
}

export function nativeThinkingDuration(bytes: Buffer): number | undefined {
  try {
    if (bytes.length > MAX_STEP_BYTES) return
    const planner = fields(bytes, 20).get(20)
    if (!Buffer.isBuffer(planner)) return
    const duration = fields(planner, 11).get(11)
    if (!Buffer.isBuffer(duration)) return
    const parts = fields(duration, 1, 2)
    const seconds = parts.get(1) ?? 0
    const nanos = parts.get(2) ?? 0
    if (typeof seconds !== 'number' || typeof nanos !== 'number' || seconds > 86400 || nanos >= 1000000000) return
    return seconds * 1000 + nanos / 1000000
  } catch {
    return
  }
}

export interface AntigravityPlannerPreview {
  step_index: number
  content: string
  thinking: string
}

/** agy 1.5.20 updates its last planner row while generating (status 8), but
 * appends the transcript only on completion. Read that row without creating or
 * changing the native database; the journal remains the durable authority. */
function preparePreview(db: Database.Database) {
  // Filtering in WHERE would revive an older unfinished step. Inspect only
  // the newest row and let SQLite omit irrelevant or oversized blobs.
  return db.prepare(`
    SELECT idx, CASE WHEN step_type = 15 AND status = 8
      AND typeof(step_payload) = 'blob' AND length(step_payload) <= ?
      THEN step_payload END AS step_payload
    FROM steps ORDER BY idx DESC LIMIT 1
  `)
}

function readPreview(query: Database.Statement): AntigravityPlannerPreview | undefined {
  const row = query.get(MAX_STEP_BYTES) as { idx: number; step_payload: Buffer | null } | undefined
  if (!row || !Number.isSafeInteger(row.idx) || row.idx < 0 || !Buffer.isBuffer(row.step_payload)) return
  const planner = fields(row.step_payload, 20).get(20)
  if (!Buffer.isBuffer(planner)) return
  const parts = fields(planner, 1, 3)
  const content = parts.get(1)
  const thinking = parts.get(3)
  if (content !== undefined && !Buffer.isBuffer(content)) return
  if (thinking !== undefined && !Buffer.isBuffer(thinking)) return
  return {
    step_index: row.idx,
    content: content?.toString('utf8') ?? '',
    thinking: thinking?.toString('utf8') ?? '',
  }
}

/** Own one read-only statement during a turn. A rewind may swap the file
 * under the same conversation ID. Never cache the row itself (mutable idx). */
export class PlannerReader {
  private db?: Database.Database
  private query?: Database.Statement
  private identity?: string

  constructor(private readonly appDir: string) {}

  read(nativeId: string, keepOpen: boolean): AntigravityPlannerPreview | undefined {
    try {
      if (!validConversation.test(nativeId)) {
        this.close()
        return
      }
      if (keepOpen) {
        const file = path.join(this.appDir, 'conversations', nativeId + '.db')
        const { dev, ino } = fs.statSync(file, { bigint: true })
        const identity = `${nativeId}:${dev}:${ino}`
        if (this.identity !== identity || !ino) this.close()
        this.identity = identity
      } else this.close()
      if (!this.query) {
        this.db = openConversation(this.appDir, nativeId)
        if (!this.db) return
        this.query = preparePreview(this.db)
      }
      return readPreview(this.query)
    } catch {
      // Locked, missing or incomplete native DB. Retry on the next tick.
      this.close()
      return
    } finally {
      if (!keepOpen) this.close()
    }
  }

  close(): void {
    this.query = undefined
    this.identity = undefined
    this.db?.close()
    this.db = undefined
  }
}

/** One readonly, short-lived lookup; a missing/incomplete native write carries
 * no duration. The CLI's settings are the source of its /thinking preference. */
export function antigravityThinking(
  appDir: string,
  nativeId: string,
  index: number,
): {
  thinkingDurationMs?: number
  thinkingExpanded?: boolean
} {
  let db: Database.Database | undefined
  const metadata: { thinkingDurationMs?: number; thinkingExpanded?: boolean } = {}
  metadata.thinkingExpanded = antigravityThinkingExpanded(appDir)
  try {
    if (!Number.isSafeInteger(index) || index < 0) return metadata
    db = openConversation(appDir, nativeId)
    if (!db) return metadata
    const row = db
      .prepare(
        `
      SELECT step_payload FROM steps WHERE idx = ? AND step_type = 15
        AND typeof(step_payload) = 'blob' AND length(step_payload) <= ?
    `,
      )
      .get(index, MAX_STEP_BYTES) as { step_payload?: Buffer } | undefined
    if (Buffer.isBuffer(row?.step_payload)) {
      const duration = nativeThinkingDuration(row.step_payload)
      if (duration !== undefined) metadata.thinkingDurationMs = duration
    }
  } catch {
    /* The CLI may still be committing this step; never invent timing. */
  } finally {
    db?.close()
  }
  return metadata
}

export function antigravityThinkingExpanded(appDir: string): boolean | undefined {
  try {
    const settings = JSON.parse(fs.readFileSync(path.join(appDir, 'settings.json'), 'utf8'))
    if (typeof settings?.showThinking === 'boolean') return settings.showThinking
    // Native /thinking OFF removes the key; a valid settings object then uses
    // the CLI's collapsed default. An unreadable file supplies no preference.
    if (isRecord(settings) && !('showThinking' in settings)) return false
  } catch {
    /* A missing file supplies no display preference. */
  }
  return undefined
}
