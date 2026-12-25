// agy 1.5.24: conversations/<id>.db, steps.step_format=0 is a
// serialized gemini_coder.Step. Field numbers come from the CLI binary's
// trajectory.proto / cortex.proto and codeium_common Go protobuf tags;
// the SQLite schema and payload envelope were checked against a real 1.5.24
// conversation. This is a native store, not its lossy transcript projection.
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import Database from 'better-sqlite3'
import type { ConversationContinuation } from '../conversation/continuation'
import type { LogItem } from '../conversation/log-read'
import { nativeMedia } from '../conversation/media'
import { antigravityDatabase } from './antigravity-home'
import { AntigravityImports } from './antigravity-import-reader'
import { steps } from './antigravity-import-steps'
import { MIGRATION, repairJournal } from './antigravity-journal-repair'
import { bytes, message, number } from './antigravity-protobuf'

/** Documented Bridge idempotency and migration receipt tables co-located in SQLite. */
export const ANTIGRAVITY_BRIDGE_RECEIPT_TABLES: ReadonlySet<string> = new Set([
  'bridge_imports',
  'bridge_import_migrations',
])

const hash = (s: string) => createHash('sha256').update(s).digest('hex')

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

function trajectoryMetadataBlob(createdAtMs: number, cwd?: string): Buffer {
  const safeMs = Number.isFinite(createdAtMs) && createdAtMs > 0 ? createdAtMs : Date.now()
  const createdAt = message(number(1, Math.floor(safeMs / 1000)), number(2, (safeMs % 1000) * 1_000_000))
  // exa.cortex_pb.CortexTrajectoryMetadata (current non-deprecated fields):
  //   2: created_at (google.protobuf.Timestamp)
  //   7: workspace_uris (repeated string)
  const fields: Buffer[] = [bytes(2, createdAt)]
  if (cwd && cwd.trim()) {
    const uri = pathToFileURL(path.resolve(cwd)).href
    fields.push(bytes(7, uri))
  }
  return message(...fields)
}

function initialize(db: Database.Database, id: string, createdAtMs: number, cwd?: string): void {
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
  db.prepare("INSERT INTO trajectory_metadata_blob (id, data) VALUES ('main', ?)").run(
    trajectoryMetadataBlob(createdAtMs, cwd),
  )
  // A journal created by this writer never held the former query=1 encoding.
  db.exec('CREATE TABLE bridge_import_migrations (name text PRIMARY KEY)')
  db.prepare('INSERT INTO bridge_import_migrations VALUES (?)').run(MIGRATION)
}

function write(file: string, items: readonly LogItem[], earlier?: string, seedId?: string, cwd?: string): boolean {
  const rows = steps(items, earlier)
  // Never create an empty 0-step Antigravity conversation database stub.
  if (seedId && rows.length === 0) return false
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const db = new Database(file, { fileMustExist: !seedId })
  try {
    // Its own transaction: a repair problem never rolls back the new steps.
    if (!seedId) repairJournal(db)
    db.transaction(() => {
      if (seedId) {
        const firstMs = Date.parse(rows[0]!.timestamp)
        initialize(db, seedId, Number.isFinite(firstMs) && firstMs > 0 ? firstMs : Date.now(), cwd)
      }
      // Extra table is our receipt in the SAME transaction as the native steps.
      // Compare metadata too: /rewind may replace a step at the same index.
      db.exec(
        'CREATE TABLE IF NOT EXISTS bridge_imports (key text PRIMARY KEY,idx integer NOT NULL,metadata blob NOT NULL)',
      )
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
  return true
}

/** Remove a previously imported step (by its bridge_imports key) from the
 *  Antigravity SQLite store on restart rollback. */
export function rollbackAntigravityImport(id: string, key: string): void {
  const file = antigravityDatabase(id)
  if (!file || !fs.existsSync(file)) return
  const db = new Database(file, { fileMustExist: true })
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bridge_imports'").get()) return
    db.transaction(() => {
      const rows = db.prepare('SELECT idx, metadata FROM bridge_imports WHERE key=?').all(key) as Array<{
        idx: number
        metadata: Buffer
      }>
      const delStep = db.prepare('DELETE FROM steps WHERE idx=? AND metadata=?')
      for (const row of rows) delStep.run(row.idx, row.metadata)
      db.prepare('DELETE FROM bridge_imports WHERE key=?').run(key)
    })()
  } finally {
    db.close()
  }
}

export function antigravityImports(id: string): AntigravityImports {
  return new AntigravityImports(antigravityDatabase(id))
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
    let seeded: boolean
    try {
      seeded = write(file, await nativeMedia(items, context), context.earlier, id, context.cwd)
    } catch (error) {
      fs.rmSync(file, { force: true })
      throw error
    }
    if (!seeded) return { kind: 'fallback', reason: 'native_seed_failed', detail: 'no steps to seed' }
    return { kind: 'seeded', nativeId: id }
  },
  async sync(target, items, context) {
    const file = antigravityDatabase(target.nativeId)
    if (!file || !fs.existsSync(file))
      return { kind: 'fallback', reason: 'native_sync_failed', detail: 'native database missing' }
    write(file, await nativeMedia(items, context), context.earlier)
    return { kind: 'delivered' }
  },
  async discard(target) {
    const file = antigravityDatabase(target.nativeId)
    if (file) fs.rmSync(file, { force: true })
  },
}
