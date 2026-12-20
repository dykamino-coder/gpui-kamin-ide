// One-time cleanup of user-input request rows duplicated by transcript replay
// (INC-2026-0078).
//
// Until the replay fix, every resume/reattach re-fired the "user input"
// recorder for each historical user message of the transcript. Each firing
// inserted a NEW `requests` row (fresh random id) for the same message: same
// original `timestamp` (the JSONL entry's own) and same `user_message`, but the
// session_key of the CURRENT PTY session and the user who resumed. So the
// duplicates differ from the original only in id/session_key/user_name.
//
// The identity of one real input is therefore (timestamp, user_message): a
// genuinely repeated message has a different timestamp and is kept. Of each
// group the earliest-inserted row (lowest rowid) is the original live insert,
// carrying the original session and user, and survives.
//
// The success marker commits with the delete. A separate attempt counter and
// a fixed recovery snapshot limit disk use even across a process crash.

import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import type { DuckDBConnection } from '@duckdb/node-api'
import { getDataDir, getDuckDbPath, withExclusiveDb } from './lifecycle'
import { errorLog, infoLog } from '../../logging'
import { lifecycleLog } from '../../logging/lifecycle'

export const REQUESTS_DEDUPE_FLAG = 'requests_replay_dedupe_v1'
const ATTEMPTS_KEY = 'requests_replay_dedupe_v1_attempts'
const MAX_ATTEMPTS = 3
const RETENTION_MS = 7 * 86400_000
const DISK_RESERVE_BYTES = 1024 ** 3

const SCOPE = `endpoint = 'pty' AND method = 'INPUT' AND COALESCE(CAST(is_user_request AS INTEGER), 0) = 1`

export interface DedupeResult {
  status: 'done' | 'already-done' | 'skipped-no-space' | 'blocked-backup' | 'attempt-limit' | 'failed'
  deleted: number
  backup?: string
}

function backupPaths() {
  const backup = path.join(getDataDir(), 'proxy.pre-dedupe-v1.duckdb')
  return { backup, partial: path.join(getDataDir(), 'proxy.pre-dedupe-v1.partial.duckdb') }
}

async function setting(conn: DuckDBConnection, key: string): Promise<string | undefined> {
  const rows = (await conn.runAndReadAll('SELECT value FROM settings WHERE key = ?', [key])).getRowObjects() as {
    value: string
  }[]
  return rows[0]?.value
}

async function setSetting(conn: DuckDBConnection, key: string, value: string): Promise<void> {
  await conn.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT DO UPDATE SET value = excluded.value', [
    key,
    value,
  ])
}

async function freeBytes(dir: string): Promise<number> {
  const s = await fsp.statfs(dir)
  return Number(s.bavail) * Number(s.bsize)
}

function failureKind(error: unknown): string {
  const message = String(error)
  if (/no space left|enospc|max.temp.directory.size/i.test(message)) return 'disk'
  if (/out of memory|failed to allocate|could not allocate/i.test(message)) return 'memory'
  if (/unique file handle|conflicting lock|file.*already (open|attached)/i.test(message)) return 'file_conflict'
  if (/transaction|still running after|cannot checkpoint/i.test(message)) return 'transaction'
  if (/constraint|duplicate key/i.test(message)) return 'constraint'
  if (/catalog error|binder error|parser error/i.test(message)) return 'sql'
  if (/permission denied|access is denied|i\/o error|io exception/i.test(message)) return 'io'
  return 'unknown'
}

/** Only this migration's own completed snapshot expires, after a proven commit. */
export async function pruneRequestsDedupeBackup(): Promise<void> {
  const { backup } = backupPaths()
  if (!fs.existsSync(backup)) return
  await withExclusiveDb(async (conn) => {
    const done = await setting(conn, REQUESTS_DEDUPE_FLAG)
    if (done && Date.now() - Date.parse(done) >= RETENTION_MS) {
      await fsp.rm(backup, { force: true })
    }
  })
}

async function writeBackup(conn: DuckDBConnection, backup: string, partial: string): Promise<void> {
  const cat = (await conn.runAndReadAll('SELECT current_catalog() AS c')).getRowObjects()[0] as { c: unknown }
  await conn.run(`ATTACH '${partial.replaceAll("'", "''")}' AS dedupe_backup`)
  let complete = false
  try {
    await conn.run(`COPY FROM DATABASE "${String(cat.c).replaceAll('"', '""')}" TO dedupe_backup`)
    await conn.run('CHECKPOINT dedupe_backup')
    complete = true
  } finally {
    // A detach failure leaves the partial in place and blocks automatic retries.
    await conn.run('DETACH dedupe_backup')
    if (!complete) {
      await fsp.rm(partial, { force: true })
      await fsp.rm(`${partial}.wal`, { force: true })
    }
  }
  if (fs.existsSync(`${partial}.wal`)) throw new Error('Dedupe snapshot still has a WAL')
  await fsp.rename(partial, backup)
}

/** Delete replay duplicates once. `opts.backup=false` only for tests. */
export async function dedupeReplayedRequests(
  opts: { backup?: boolean; free?: (dir: string) => Promise<number> } = {},
): Promise<DedupeResult> {
  const doBackup = opts.backup ?? true
  let stage = 'exclusive_window'
  try {
    return await withExclusiveDb(async (conn) => {
      stage = 'preflight'
      if ((await setting(conn, REQUESTS_DEDUPE_FLAG)) !== undefined) return { status: 'already-done', deleted: 0 }
      let backup: string | undefined
      if (doBackup) {
        const files = backupPaths()
        if ([files.backup, files.partial, `${files.partial}.wal`].some((file) => fs.existsSync(file))) {
          errorLog('[db-maint] requests dedupe blocked: prior snapshot needs review')
          return { status: 'blocked-backup', deleted: 0 }
        }
        const attempts = Number((await setting(conn, ATTEMPTS_KEY)) ?? 0)
        if (!Number.isSafeInteger(attempts) || attempts < 0 || attempts >= MAX_ATTEMPTS) {
          errorLog('[db-maint] requests dedupe blocked: attempt limit reached')
          return { status: 'attempt-limit', deleted: 0 }
        }
        const hasSpace = async (): Promise<boolean> => {
          const size = (await fsp.stat(getDuckDbPath())).size
          const free = await (opts.free ?? freeBytes)(getDataDir())
          if (free >= size * 2 + DISK_RESERVE_BYTES) return true
          errorLog('[db-maint] requests dedupe skipped: not enough disk for the backup copy', { size, free })
          return false
        }
        if (!(await hasSpace())) return { status: 'skipped-no-space', deleted: 0 }
        stage = 'checkpoint'
        await conn.run('CHECKPOINT')
        if (!(await hasSpace())) return { status: 'skipped-no-space', deleted: 0 }
        stage = 'attempt_marker'
        await setSetting(conn, ATTEMPTS_KEY, String(attempts + 1))
        stage = 'backup'
        lifecycleLog('db_requests_dedupe', { status: 'backup-started' })
        await writeBackup(conn, files.backup, files.partial)
        backup = files.backup
      }
      const count = async (): Promise<number> => {
        const r = (
          await conn.runAndReadAll(`SELECT count(*) AS n FROM requests WHERE ${SCOPE}`)
        ).getRowObjects()[0] as {
          n: bigint
        }
        return Number(r.n)
      }
      stage = 'delete'
      lifecycleLog('db_requests_dedupe', { status: 'delete-started' })
      const before = await count()
      await conn.run('BEGIN')
      let deleted: number
      try {
        await conn.run(
          `DELETE FROM requests
           WHERE ${SCOPE}
             AND rowid NOT IN (
               SELECT min(rowid) FROM requests WHERE ${SCOPE}
               GROUP BY timestamp, user_message
             )`,
        )
        deleted = before - (await count())
        stage = 'commit'
        await setSetting(conn, REQUESTS_DEDUPE_FLAG, new Date().toISOString())
        await conn.run('COMMIT')
      } catch (e) {
        await conn
          .run('ROLLBACK')
          .catch((error) => errorLog('[db-maint] requests dedupe rollback failed', { kind: failureKind(error) }))
        throw e
      }
      infoLog('[db-maint] replay-duplicated user input rows removed', { deleted })
      return { status: 'done', deleted, backup }
    })
  } catch (e) {
    errorLog('[db-maint] requests dedupe failed', { stage, kind: failureKind(e) })
    return { status: 'failed', deleted: 0 }
  }
}

/** The regular maintenance scheduler owns checkpoint, compaction and expiry. */
export async function runRequestsDedupeAtBoot(): Promise<void> {
  const result = await dedupeReplayedRequests()
  lifecycleLog('db_requests_dedupe', { status: result.status, entries: result.deleted })
}
