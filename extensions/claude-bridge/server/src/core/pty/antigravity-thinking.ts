import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'

/** The native CortexStep protobuf (agy 1.5.20): planner_response=20,
 * thinking_duration=11 (google.protobuf.Duration). No elapsed-time estimate. */
function fields(bytes: Buffer): Map<number, Buffer | bigint> {
  const result = new Map<number, Buffer | bigint>()
  let at = 0
  const varint = () => {
    let value = 0n
    for (let shift = 0n; shift < 70n && at < bytes.length; shift += 7n) {
      const byte = bytes[at++]!
      value |= BigInt(byte & 127) << shift
      if (!(byte & 128)) return value
    }
    throw new Error('Invalid protobuf varint')
  }
  while (at < bytes.length) {
    const tag = Number(varint())
    const field = tag >>> 3
    if (!field) throw new Error('Invalid protobuf field')
    switch (tag & 7) {
      case 0:
        result.set(field, varint())
        break
      case 2: {
        const size = Number(varint())
        if (!Number.isSafeInteger(size) || size < 0 || size > bytes.length - at)
          throw new Error('Invalid protobuf size')
        result.set(field, bytes.subarray(at, at + size))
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
    if (bytes.length > 4 * 1024 * 1024) return
    const planner = fields(bytes).get(20)
    if (!Buffer.isBuffer(planner)) return
    const duration = fields(planner).get(11)
    if (!Buffer.isBuffer(duration)) return
    const parts = fields(duration)
    const seconds = parts.get(1) ?? 0n
    const nanos = parts.get(2) ?? 0n
    if (typeof seconds !== 'bigint' || typeof nanos !== 'bigint' || seconds > 86400n || nanos >= 1000000000n) return
    return Number(seconds) * 1000 + Number(nanos) / 1000000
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
export function antigravityPlannerPreview(appDir: string, nativeId: string): AntigravityPlannerPreview | undefined {
  let db: Database.Database | undefined
  try {
    if (!/^[a-f0-9-]{36}$/i.test(nativeId)) return
    db = new Database(path.join(appDir, 'conversations', `${nativeId}.db`), {
      readonly: true,
      fileMustExist: true,
      timeout: 0,
    })
    const row = db.prepare('SELECT idx, step_type, status, step_payload FROM steps ORDER BY idx DESC LIMIT 1').get() as
      { idx: number; step_type: number; status: number; step_payload: Buffer } | undefined
    if (
      !row ||
      row.step_type !== 15 ||
      row.status !== 8 ||
      !Number.isSafeInteger(row.idx) ||
      row.idx < 0 ||
      !Buffer.isBuffer(row.step_payload) ||
      row.step_payload.length > 4 * 1024 * 1024
    )
      return
    const planner = fields(row.step_payload).get(20)
    if (!Buffer.isBuffer(planner)) return
    const parts = fields(planner)
    const content = parts.get(1)
    const thinking = parts.get(3)
    if (content !== undefined && !Buffer.isBuffer(content)) return
    if (thinking !== undefined && !Buffer.isBuffer(thinking)) return
    return {
      step_index: row.idx,
      content: content?.toString('utf8') ?? '',
      thinking: thinking?.toString('utf8') ?? '',
    }
  } catch {
    // An incomplete write, locked/missing DB or unknown schema supplies no preview.
    return
  } finally {
    db?.close()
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
    if (!/^[a-f0-9-]{36}$/i.test(nativeId) || !Number.isSafeInteger(index) || index < 0) return metadata
    db = new Database(path.join(appDir, 'conversations', `${nativeId}.db`), { readonly: true, fileMustExist: true })
    const row = db.prepare('SELECT step_payload FROM steps WHERE idx = ? AND step_type = 15').get(index) as
      { step_payload?: Buffer } | undefined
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
    if (settings && typeof settings === 'object' && !Array.isArray(settings) && !('showThinking' in settings))
      return false
  } catch {
    /* A missing file supplies no display preference. */
  }
  return undefined
}
