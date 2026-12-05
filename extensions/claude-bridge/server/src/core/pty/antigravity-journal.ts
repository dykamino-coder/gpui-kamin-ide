// agy 1.5.24: conversations/<id>.db, steps.step_format=0 is a
// serialized gemini_coder.Step. Field numbers come from the CLI binary's
// trajectory.proto / cortex.proto and codeium_common Go protobuf tags;
// the SQLite schema and payload envelope were checked against a real 1.5.24
// conversation. This is a native store, not its lossy transcript projection.
import fs from 'node:fs'
import { nativeMedia } from '../conversation/media'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import Database from 'better-sqlite3'
import type { ContentBlock } from '../../shared/jsonl-types'
import type { ConversationContinuation } from '../conversation/continuation'
import { portableTurns, contentText } from '../conversation/portable-turns'
import type { LogItem } from '../conversation/unified-log'
import { defaultAntigravityHome } from './antigravity-home'

export function antigravityDatabase(id: string): string | null {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null
  return path.join(defaultAntigravityHome(), '.gemini', 'antigravity-cli', 'conversations', `${id}.db`)
}

export function hasAntigravitySteps(id: string): boolean {
  const file = antigravityDatabase(id)
  if (!file || !fs.existsSync(file)) return false
  let db: Database.Database | undefined
  try {
    db = new Database(file, { readonly: true, fileMustExist: true })
    return !!db.prepare('SELECT 1 FROM steps LIMIT 1').get()
  } catch {
    return false
  } finally {
    db?.close()
  }
}

const hash = (s: string) => createHash('sha256').update(s).digest('hex')
function varint(n: number): Buffer {
  const bytes: number[] = []
  do {
    const b = n % 128
    n = Math.floor(n / 128)
    bytes.push(b + (n ? 128 : 0))
  } while (n)
  return Buffer.from(bytes)
}
const number = (field: number, n: number) => Buffer.concat([varint(field * 8), varint(n)])
const bytes = (field: number, value: Buffer | string) => {
  const b = typeof value === 'string' ? Buffer.from(value) : value
  return Buffer.concat([varint(field * 8 + 2), varint(b.length), b])
}
const message = (...fields: Buffer[]) => Buffer.concat(fields)

/** Retain unknown protobuf fields byte for byte when repairing old imports. */
function protobufFields(input: Buffer): Array<{ field: number; wire: number; raw: Buffer; value: Buffer }> {
  let offset = 0
  const read = () => {
    let value = 0
    let scale = 1
    for (let count = 0; count < 10 && offset < input.length; count++) {
      const byte = input[offset++]!
      value += (byte & 127) * scale
      if (!(byte & 128)) return value
      scale *= 128
    }
    throw new Error('Invalid imported protobuf varint')
  }
  const fields = []
  while (offset < input.length) {
    const start = offset
    const tag = read()
    const wire = tag % 8
    let value: Buffer = Buffer.alloc(0)
    if (wire === 2) {
      const size = read()
      value = input.subarray(offset, offset + size)
      offset += size
    } else if (wire === 0) read()
    else if (wire === 1 || wire === 5) offset += wire === 1 ? 8 : 4
    else throw new Error('Invalid imported protobuf wire type')
    if (offset > input.length) throw new Error('Truncated imported protobuf field')
    fields.push({ field: Math.floor(tag / 8), wire, raw: input.subarray(start, offset), value })
  }
  return fields
}

function repairImportedUserInputs(db: Database.Database): void {
  db.exec('CREATE TABLE IF NOT EXISTS bridge_import_migrations (name text PRIMARY KEY)')
  const migration = 'user_response_2'
  if (db.prepare('SELECT 1 FROM bridge_import_migrations WHERE name=?').get(migration)) return
  const update = db.prepare('UPDATE steps SET step_payload=? WHERE idx=?')
  // Receipts must match the current metadata: never modify CLI-authored or rewound steps.
  const imported = db.prepare(`SELECT s.idx,s.step_payload FROM bridge_imports b
    JOIN steps s ON s.idx=b.idx AND s.metadata=b.metadata WHERE s.step_type=14 AND s.step_format=0`)
  for (const row of imported.all() as Array<{ idx: number; step_payload: Buffer }>) {
    const envelope = protobufFields(row.step_payload)
    let changed = false
    const repaired = envelope.map((field) => {
      if (field.field !== 19 || field.wire !== 2) return field.raw
      const body = protobufFields(field.value)
      if (body.some((part) => part.field === 2 && part.wire === 2 && part.value.length)) return field.raw
      const query = body.find((part) => part.field === 1 && part.wire === 2)
      if (!query) return field.raw
      changed = true
      return bytes(
        19,
        message(
          ...body.filter((part) => part.field !== 2).map((part) => (part === query ? bytes(2, part.value) : part.raw)),
        ),
      )
    })
    if (changed) update.run(message(...repaired), row.idx)
  }
  db.prepare('INSERT INTO bridge_import_migrations VALUES (?)').run(migration)
}

function images(content: string | ContentBlock[]): Buffer[] {
  if (typeof content === 'string') return []
  return content.flatMap((block) => {
    if (block.type === 'tool_result') return images(block.content)
    if ((block.type as string) !== 'image') return []
    const source = (
      block as unknown as { source?: { type?: string; media_type?: string; data?: string; url?: string } }
    ).source
    // codeium_common.Media: mime_type=1, inline_data=2 (raw bytes), uri=5.
    // The older ImageData/images fields are deprecated and the current CLI
    // projects them as [image] without presenting their pixels to the model.
    if (source?.type === 'base64' && source.data && source.media_type)
      return [message(bytes(1, source.media_type), bytes(2, Buffer.from(source.data, 'base64')))]
    const match = /^data:([^;]+);base64,(.*)$/s.exec(source?.url ?? '')
    if (match) return [message(bytes(1, match[1]!), bytes(2, Buffer.from(match[2]!, 'base64')))]
    return source?.url ? [bytes(5, source.url)] : []
  })
}

interface Step {
  key: string
  type: number
  field: number
  body: Buffer
  timestamp: string
  status?: number
}
function steps(items: readonly LogItem[], earlier?: string): Step[] {
  const out: Step[] = []
  const calls = new Map<string, { name: string; encoded: Buffer }>()
  for (const turn of portableTurns(items, 'antigravity', { earlier })) {
    const blocks = typeof turn.content === 'string' ? [{ type: 'text' as const, text: turn.content }] : turn.content
    const timestamp = turn.entry?.timestamp ?? '1970-01-01T00:00:00Z'
    const text = blocks
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
    const pics = images(blocks.filter((b) => b.type !== 'tool_result'))
    const use = blocks.filter((b): b is Extract<ContentBlock, { type: 'tool_use' }> => b.type === 'tool_use')
    if (turn.role === 'assistant') {
      const encoded = use.map((b) => {
        // portableTurns retains only answered calls with a nonempty id.
        const call = message(bytes(1, b.id!), bytes(2, b.name), bytes(3, JSON.stringify(b.input ?? {})))
        calls.set(b.id!, { name: b.name, encoded: call })
        return bytes(7, call)
      })
      if (text || encoded.length)
        out.push({ key: turn.key, timestamp, type: 15, field: 20, body: message(bytes(1, text), ...encoded) })
      // USER_INPUT is the native agy image carrier. Keep an assistant's
      // attachment as data with its provenance rather than inventing a
      // PLANNER_RESPONSE protobuf field.
      if (pics.length)
        out.push({
          key: `${turn.key}:media`,
          timestamp,
          type: 14,
          field: 19,
          body: message(bytes(2, 'Attachment from the preceding assistant response.'), ...pics.map((p) => bytes(9, p))),
        })
    } else {
      if (text || pics.length)
        out.push({
          key: turn.key,
          timestamp,
          type: 14,
          field: 19,
          // cortex.proto: user_response=2; query=1 is deprecated and ignored by the model.
          body: message(bytes(2, text), ...pics.map((p) => bytes(9, p))),
        })
      for (const b of blocks)
        if (b.type === 'tool_result') {
          const call = calls.get(b.tool_use_id)
          if (!call) throw new Error('Antigravity import has an unmatched tool result')
          out.push({
            key: `${turn.key}:result:${b.tool_use_id}`,
            timestamp,
            type: 38,
            // Real cortex.proto CortexStepStatus: ERROR=7, DONE=3.
            status: b.is_error ? 7 : 3,
            field: 47,
            body: message(
              bytes(1, 'bridge'),
              bytes(2, call.encoded),
              bytes(3, contentText(b.content)),
              ...images(b.content).map((p) => bytes(6, p)),
            ),
          })
        }
    }
  }
  return out
}

function initialize(db: Database.Database, id: string): void {
  // agy 1.5.20 silently excludes version-0 databases from --conversation.
  // Its native SQLite store uses version 1, including for imported steps.
  db.pragma('user_version = 1')
  // The CLI's actual SQLite tables, not a replacement serialization format.
  db.exec(`CREATE TABLE trajectory_meta (trajectory_id text PRIMARY KEY,cascade_id text,trajectory_type integer,source integer);
    CREATE TABLE steps (idx integer PRIMARY KEY,step_type integer NOT NULL DEFAULT 0,status integer NOT NULL DEFAULT 0,has_subtrajectory numeric NOT NULL DEFAULT false,metadata blob,error_details blob,permissions blob,task_details blob,render_info blob,step_payload blob,step_format integer NOT NULL DEFAULT 0);
    CREATE TABLE gen_metadata (idx integer PRIMARY KEY,data blob,size integer NOT NULL DEFAULT 0);
    CREATE TABLE executor_metadata (idx integer PRIMARY KEY,data blob);
    CREATE TABLE parent_references (idx integer PRIMARY KEY,data blob);
    CREATE TABLE trajectory_metadata_blob (id text DEFAULT 'main' PRIMARY KEY,data blob);
    CREATE TABLE battle_mode_infos (idx integer PRIMARY KEY,data blob);`)
  db.prepare('INSERT INTO trajectory_meta VALUES (?,?,4,17)').run(id, id)
}

function write(file: string, items: readonly LogItem[], earlier?: string, seedId?: string): void {
  const rows = steps(items, earlier)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const db = new Database(file, { fileMustExist: !seedId })
  try {
    db.transaction(() => {
      if (seedId) initialize(db, seedId)
      // Extra table is our receipt in the SAME transaction as the native steps.
      // Compare metadata too: /rewind may replace a step at the same index.
      db.exec(
        'CREATE TABLE IF NOT EXISTS bridge_imports (key text PRIMARY KEY,idx integer NOT NULL,metadata blob NOT NULL)',
      )
      repairImportedUserInputs(db)
      const present = db.prepare(
        'SELECT 1 FROM bridge_imports b JOIN steps s ON s.idx=b.idx AND s.metadata=b.metadata WHERE b.key=?',
      )
      const insert = db.prepare(
        'INSERT INTO steps (idx,step_type,status,metadata,step_payload,step_format) VALUES (?,?,?,?,?,0)',
      )
      const receipt = db.prepare('INSERT OR REPLACE INTO bridge_imports VALUES (?,?,?)')
      let idx = (db.prepare('SELECT COALESCE(MAX(idx),-1)+1 AS n FROM steps').get() as { n: number }).n
      for (const row of rows) {
        if (present.get(row.key)) continue
        const ms = Date.parse(row.timestamp)
        const time = Number.isFinite(ms) ? Math.max(0, ms) : 0
        const metadata = message(
          bytes(1, message(number(1, Math.floor(time / 1000)), number(2, (time % 1000) * 1_000_000))),
          number(3, row.type === 14 ? 4 : 2),
          bytes(12, `bridge-${hash(row.key).slice(0, 32)}`),
        )
        insert.run(
          idx,
          row.type,
          row.status ?? 3,
          metadata,
          message(number(1, row.type), number(4, row.status ?? 3), bytes(5, metadata), bytes(row.field, row.body)),
        )
        receipt.run(row.key, idx, metadata)
        idx++
      }
    })()
  } finally {
    db.close()
  }
  fs.chmodSync(file, 0o600)
}

/** Ignore a CLI projection of a step imported from the unified log. The
 * current native metadata must still match: an index alone fails on rewind. */
export function importedAntigravityStep(id: string, index: number): boolean {
  const file = antigravityDatabase(id)
  if (!file || !fs.existsSync(file)) return false
  const db = new Database(file, { readonly: true, fileMustExist: true })
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bridge_imports'").get()) return false
    return !!db
      .prepare('SELECT 1 FROM bridge_imports b JOIN steps s ON s.idx=b.idx AND s.metadata=b.metadata WHERE b.idx=?')
      .get(index)
  } finally {
    db.close()
  }
}

export const antigravityContinuation: ConversationContinuation = {
  openWrite: 'restart',
  // Conservative inline media envelope; original text and results stay whole.
  // The destination CLI compacts its own context when needed.
  budget: {
    tokens: 100_000,
    estimate: (content) => {
      if (!content) return 0
      if (typeof content === 'string') return Math.ceil(Buffer.byteLength(content) / 3)
      return content.reduce(
        (n, b) =>
          n +
          (b.type === 'image'
            ? 4096
            : b.type === 'tool_result'
              ? antigravityContinuation.budget!.estimate(b.content)
              : Math.ceil(Buffer.byteLength(JSON.stringify(b)) / 3)),
        0,
      )
    },
  },
  async seed(_target, items, context) {
    const id = randomUUID()
    const file = antigravityDatabase(id)!
    try {
      write(
        file,
        await nativeMedia(items, context.log, context.conversationDir, context.readAttachment),
        context.earlier,
        id,
      )
    } catch (error) {
      fs.rmSync(file, { force: true })
      throw error
    }
    return { kind: 'seeded', nativeId: id }
  },
  async sync(target, items, context) {
    const file = antigravityDatabase(target.nativeId)
    if (!file || !fs.existsSync(file))
      return { kind: 'fallback', reason: 'native_sync_failed', detail: 'native database missing' }
    write(file, await nativeMedia(items, context.log, context.conversationDir, context.readAttachment), context.earlier)
    return { kind: 'delivered' }
  },
  async discard(target) {
    const file = antigravityDatabase(target.nativeId)
    if (file) fs.rmSync(file, { force: true })
  },
}
