import { isTranscriptRecord } from '../../shared/jsonl-record'
// Incremental JSONL → DuckDB sweeper.
//
// Reads only the newly-appended bytes of each `~/.claude/projects/<slug>/
// <conv>.jsonl` since the last scan (offset stored in `jsonl_offsets`),
// inserts every meaningful entry into `jsonl_events` keyed by uuid
// (idempotent — INSERT … ON CONFLICT DO NOTHING). Survives:
//  - JSONL deletion (we already have the rows in DuckDB).
//  - /branch rollback (existing uuids stay; new branch's uuids are added).
//  - File truncation/compaction (size < last_offset → reset offset to 0).
//
// Each user message is later annotated with the model the next assistant
// reply used. We do this in two passes per file: first INSERT … ON
// CONFLICT DO NOTHING every entry, then UPDATE jsonl_events SET model =
// <derived> WHERE type='user' AND model IS NULL — derivation finds
// the next assistant in timestamp order within the same session.
//
// Runs:
//  - Once at server boot (full catch-up).
//  - Every 5 min on a timer (catches dormant tabs / external `claude`
//    invocations that don't go through bridge's live watcher).
//  - Optionally also driven by JsonlWatcher per-tail event (live mode).
//
// DuckDB notes:
//  - Neo prepares and destroys each parameterized db.run() statement. Insert
//    a bounded row batch in one statement, rather than paying that overhead
//    repeatedly for smaller chunks. BEGIN / COMMIT keeps the batch atomic.
//  - Every WRITE goes through `withStatsWrite` (database/write-lock.ts).
//    Two concurrent write transactions can fail each other's COMMIT, and a
//    failed COMMIT whose rollback touches an index is a FatalException that
//    kills the process — this is how 6.3.131 died. Reads stay parallel.
//  - A batch is deduplicated by uuid before INSERT (jsonl-batch.ts):
//    ON CONFLICT only covers rows already committed, and a duplicate inside
//    one transaction surfaces at COMMIT — the same fatal path.

import { createHash } from 'crypto'
import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import type { DuckDBConnection } from '@duckdb/node-api'
import { getDb } from './database/lifecycle'
import { withStatsWrite } from './database/write-lock'
import { writeSessionToken } from './database/session-owners'
import { dedupeByUuid } from './jsonl-batch'
import { markDirtySql, markRowsDirtySql, scheduleRollupDrain } from './database/rollup'
import { debugLog, warnLog } from '../logging'
import { readJsonlLines } from '../pty/jsonl-lines'
import {
  engineContextOf,
  isBridgeRecord,
  isEngineUsageLine,
  isServiceUsage,
  isUsagelessItemLine,
  lineEngine,
} from '../../shared/engine-accounting'
import { insertEngineCostsSql, insertUsageGroupsSql, insertCostGroupsSql } from './database/engine-costs'
import { EngineCostProjection, type CostState } from '../../shared/engine-cost-projection'
import { legacyServiceUsage } from '../../shared/legacy-usage'
import { rescanCodexTranscriptsOnce } from './codex-rescan'
import { projectsDir } from '../conversation/native-paths'

const PROJECTS_DIR = projectsDir()
// One write transaction never exceeds this many rows; a checkpoint also
// commits the durable byte cursor after this many source bytes.
const SWEEP_BATCH_ROWS = 500
const SWEEP_BATCH_BYTES = 8 * 1024 * 1024
// Historical accounting is eventual. Amortize per-file SQL and reader setup
// over eight MiB, still yielding inside the reader and between 500-row writes.
// Each complete-line turn then gives other files a turn and pauses.
export const SWEEP_SLICE_BYTES = SWEEP_BATCH_BYTES
const SWEEP_PAUSE_MS = 100
const PROJECTION_VERSION = 4
const unchanged = new Map<string, { signature: string; attribution: string; checkedAt: number }>()
const UNCHANGED_LIMIT = 2048

interface UsageBlock {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
  cache_creation?: { ephemeral_1h_input_tokens?: number }
}

/** All time-grouping (heatmap, peakHour, streaks, daily timeseries) is
 *  done on the client in the user's local timezone — we only validate
 *  the timestamp here and store it as-is (UTC ISO from CLI). The legacy
 *  `day`/`hour` columns stay NULL on new inserts; SQL aggregates use
 *  `strftime(timestamp::TIMESTAMP, '%Y-%m-%dT%H')` instead so everything
 *  is UTC-honest regardless of the container's TZ. */
function isValidIso(tsStr: string): boolean {
  const t = Date.parse(tsStr)
  return Boolean(t) && !Number.isNaN(t)
}

const INSERT_CHUNK_ROWS = SWEEP_BATCH_ROWS
// A conflicting row is rewritten only when it gains data: a 1h cache split, or
// the engine of a codex line ingested before engines were recorded. Claude
// rows keep NULL (= claude), so a rescan of them writes nothing.
const insertEventsSql = (rows: number): string => `
  INSERT INTO jsonl_events
    (uuid, session_id, timestamp, type, model, input_tokens, output_tokens,
     cache_read_tokens, cache_write_tokens, tool_name, message_id, cache_write_1h_tokens, engine)
  VALUES ${Array.from({ length: rows }, () => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}
  ON CONFLICT (uuid) DO UPDATE SET
    cache_write_1h_tokens = GREATEST(jsonl_events.cache_write_1h_tokens, excluded.cache_write_1h_tokens),
    engine = COALESCE(jsonl_events.engine, excluded.engine),
    type = excluded.type
  WHERE excluded.cache_write_1h_tokens > jsonl_events.cache_write_1h_tokens
    OR (jsonl_events.engine IS NULL AND excluded.engine = 'codex')
    OR jsonl_events.type IS DISTINCT FROM excluded.type
`

// Before engines were recorded, every codex item line became a zero-token
// `assistant` row — a phantom API response. A full scan of a codex transcript
// removes them (only such rows: usage rows have their own uuids).
const deletePhantomItemsSql = (rows: number): string => `
  DELETE FROM jsonl_events WHERE type = 'assistant'
    AND uuid IN (${Array.from({ length: rows }, () => '?').join(', ')})
`

const SQL_GET_OFFSET = `
  SELECT last_offset, last_size, last_mtime, file_identity, projection_version, projection_state, offset_anchor
  FROM jsonl_offsets WHERE file_path = ?
`

const SQL_UPSERT_OFFSET = `
  INSERT INTO jsonl_offsets (file_path, last_offset, last_size, last_scanned_at, last_mtime, file_identity,
    projection_version, projection_state, offset_anchor)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (file_path) DO UPDATE SET
    last_offset = excluded.last_offset,
    last_size = excluded.last_size,
    last_scanned_at = excluded.last_scanned_at,
    last_mtime = excluded.last_mtime,
    file_identity = excluded.file_identity,
    projection_version = excluded.projection_version,
    projection_state = excluded.projection_state,
    offset_anchor = excluded.offset_anchor
`

// Backfill model for user rows from the next assistant in the same session.
const SQL_FILL_USER_MODELS = `
  UPDATE jsonl_events AS target
  SET model = next.model
  FROM (
    SELECT uuid, first_value(
      CASE WHEN type = 'assistant' AND model != '<synthetic>' THEN model END
      IGNORE NULLS
    ) OVER (
      ORDER BY timestamp, type = 'assistant', uuid
      ROWS BETWEEN CURRENT ROW AND UNBOUNDED FOLLOWING
    ) AS model
    FROM jsonl_events
    WHERE session_id = ? AND type IN ('user', 'assistant')
  ) AS next
  WHERE target.uuid = next.uuid AND target.type = 'user'
    AND (target.model IS NULL OR target.model = '') AND next.model IS NOT NULL
`

const SQL_LOOKUP_TOKEN = `
  SELECT token_id, user_name, deleted FROM session_tokens WHERE session_id = ?
`

// Apply token_id, user_name + is_subagent flag to all rows of a session.
// COALESCE with empty-string check heals legacy rows that got token_id=''
// from the old backfill path.
//
// The WHERE clause is CRITICAL for file size: DuckDB writes a new row version
// for every row an UPDATE touches, even when the value is unchanged, and those
// versions are only reclaimed on CHECKPOINT. The old unconditional
// `WHERE session_id = ?` rewrote every row of every session on every 5-minute
// sweep (thousands of files, forever) → the primary driver of proxy.duckdb
// bloating to 1.7 GB. The extra predicate makes the UPDATE a true no-op (0 rows
// matched) once a session is fully attributed, so steady-state sweeps stop
// churning. Bind order: SET(?,?,?,?) then WHERE(session_id, is_subagent, parent).
export const SQL_APPLY_TOKEN_AND_SUBAGENT = `
  UPDATE jsonl_events
  SET token_id = CASE WHEN token_id IS NULL OR token_id = '' THEN COALESCE(NULLIF($1, ''), token_id) ELSE token_id END,
      user_name = CASE WHEN user_name IS NULL OR user_name = '' THEN COALESCE(NULLIF($2, ''), user_name) ELSE user_name END,
      is_subagent = $3,
      parent_session_id = COALESCE(parent_session_id, $4)
  WHERE session_id = $5
    AND (
      -- Only rows this statement actually changes: an unknown (NULL/empty)
      -- attribution must not re-select the same rows on every sweep.
      ((token_id IS NULL OR token_id = '') AND NULLIF($1, '') IS NOT NULL)
      OR ((user_name IS NULL OR user_name = '') AND NULLIF($2, '') IS NOT NULL)
      OR is_subagent IS DISTINCT FROM $3
      OR (parent_session_id IS NULL AND $4 IS NOT NULL)
    )
`

// Auto-create a session_tokens row for a real bridge JSONL on first sight.
// Idempotent — won't overwrite existing rows (e.g. the onConversationId
// callback may have inserted a deleted=0 row first).
const SQL_ENSURE_SESSION_TOKEN = `
  INSERT INTO session_tokens
    (session_id, token_id, user_name, created_at, deleted)
  VALUES (?, ?, ?, ?, 0)
  ON CONFLICT (session_id) DO NOTHING
`

// Heal legacy rows where token_id was stored as '' but we now know the
// real UUID via the slug. Doesn't touch deleted flag or user_name.
const SQL_REFRESH_SESSION_TOKEN = `
  UPDATE session_tokens
  SET token_id = ?
  WHERE session_id = ? AND (token_id IS NULL OR token_id = '')
`

// Read pre-existing session metadata so the incremental sweep can resume
// accumulation (peak-in-segment, compact count, etc).
const SQL_GET_SESSION_META = `
  SELECT title, last_context, compact_boundaries, pre_boundary_snapshots
  FROM session_tokens WHERE session_id = ?
`

// Persist accumulated metadata so the dashboard sessions endpoint can
// answer with pure SQL (no JSONL file IO at request time).
const SQL_UPDATE_SESSION_META = `
  UPDATE session_tokens
  SET title = COALESCE(?, title),
      last_context = ?,
      compact_boundaries = ?,
      pre_boundary_snapshots = ?,
      context_tokens = ?
  WHERE session_id = ?
`

interface JsonlFileInfo {
  path: string
  isSubagent: boolean
  parentSessionId: string | null
}

async function* listJsonlFiles(): AsyncGenerator<JsonlFileInfo> {
  if (!fs.existsSync(PROJECTS_DIR)) return
  const slugs = await fsp.readdir(PROJECTS_DIR, { withFileTypes: true })
  for (const slug of slugs) {
    if (!slug.isDirectory()) continue
    const slugDir = path.join(PROJECTS_DIR, slug.name)
    let entries: fs.Dirent[]
    try {
      entries = await fsp.readdir(slugDir, { withFileTypes: true })
    } catch (error) {
      debugLog('jsonl-sweeper directory unavailable', { error: String(error) })
      continue
    }
    for (const e of entries) {
      if (e.isFile() && e.name.endsWith('.jsonl')) {
        yield { path: path.join(slugDir, e.name), isSubagent: false, parentSessionId: null }
      } else if (e.isDirectory()) {
        // Subagent JSONLs live under <slug>/<convId>/subagents/*.jsonl —
        // CLI's Task tool spawns each in its own file. We still want
        // their tokens counted, but flagged so Stats can exclude them
        // from "Sessions" cardinality (they're not standalone chats).
        const parentSessionId = e.name
        const subDir = path.join(slugDir, e.name, 'subagents')
        let subFiles: string[]
        try {
          subFiles = await fsp.readdir(subDir)
        } catch (error) {
          debugLog('jsonl-sweeper subagent directory unavailable', { error: String(error) })
          continue
        }
        for (const f of subFiles) {
          if (f.endsWith('.jsonl')) {
            yield { path: path.join(subDir, f), isSubagent: true, parentSessionId }
          }
        }
      }
    }
  }
}

/** Extract token attribution from a JSONL slug directory name.
 *
 *  The slug is the CLI's project folder name of the settings dir
 *  (`computeProjectSlug`). Bridge spawns the CLI with
 *  `cwd = SESSIONS_BASE/<tokenUUID><cwdSuffix>/<sessionUUID>/`, so the slug contains
 *  the token's UUID (api_tokens.id) verbatim — also when the CLI cuts a name past
 *  200 characters, as the token comes early in the path.
 *  We probe known token UUIDs against the slug — first match wins.
 *
 *  Returns the matching {tokenId, userName} or null when the slug isn't
 *  from a bridge-managed CLI invocation (e.g. user ran `claude` directly
 *  in some random directory). Non-matching JSONL still gets ingested into
 *  jsonl_events but won't be attributed to any user. */
let cachedTokens: Array<{ id: string; name: string }> | null = null
let cachedTokensAt = 0
async function tokenInfoFromSlug(
  db: DuckDBConnection,
  slug: string,
): Promise<{ tokenId: string; userName: string } | null> {
  const now = Date.now()
  if (!cachedTokens || now - cachedTokensAt > 30_000) {
    try {
      const rows = (await db.runAndReadAll('SELECT id, name FROM api_tokens')).getRowObjects() as Array<{
        id: string
        name: string
      }>
      cachedTokens = rows
      cachedTokensAt = now
    } catch (error) {
      warnLog('jsonl-sweeper owner lookup failed', { error: String(error) })
      cachedTokens = []
    }
  }
  for (const t of cachedTokens) {
    // UUID is hex+dashes — slugifying turns dashes into dashes, no
    // change. Substring match is safe: UUIDs collide with arbitrary
    // text only at astronomically low probability.
    if (slug.includes(t.id)) return { tokenId: t.id, userName: t.name }
  }
  return null
}

/** Files being processed right now. Two passes over the same file (a
 *  live-mode trigger landing during the bulk sweep) would read the same
 *  unswept bytes and race on the offset row; the second caller shares the
 *  first pass instead, and the next sweep picks up whatever was appended. */
interface SweepResult {
  inserted: number
  pending?: boolean
}
const inFlight = new Map<string, Promise<SweepResult>>()

const ANCHOR_BYTES = 4096
/** Hash of the bytes just before `offset`: the cursor resumes only where the
 *  same content still ends. Null for an offset at the start or a read failure. */
async function offsetAnchor(filePath: string, offset: number): Promise<string | null> {
  if (offset <= 0) return null
  try {
    const fh = await fsp.open(filePath, 'r')
    try {
      const start = Math.max(0, offset - ANCHOR_BYTES)
      const bytes = Buffer.alloc(offset - start)
      const { bytesRead } = await fh.read(bytes, 0, bytes.length, start)
      return createHash('sha256').update(bytes.subarray(0, bytesRead)).digest('base64')
    } finally {
      await fh.close()
    }
  } catch {
    return null
  }
}

async function processOneFile(info: JsonlFileInfo, maxBytes = Infinity): Promise<SweepResult> {
  const active = inFlight.get(info.path)
  if (active) return active
  const run = processOneFileUnguarded(info, maxBytes).finally(() => {
    inFlight.delete(info.path)
  })
  inFlight.set(info.path, run)
  return run
}

async function processOneFileUnguarded(info: JsonlFileInfo, maxBytes: number): Promise<SweepResult> {
  const filePath = info.path
  let stat: fs.Stats
  try {
    stat = await fsp.stat(filePath)
  } catch (error) {
    debugLog('jsonl-sweeper file unavailable', { error: String(error) })
    return { inserted: 0 }
  }
  const size = stat.size
  const identity = `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`
  const signature = `${identity}:${size}:${stat.mtimeMs}`
  const cached = unchanged.get(filePath)
  // Periodically recheck token attribution even when the source is unchanged.
  // No SQL, decoding or transcript IO on repeated idle scans in between.
  if (cached?.signature === signature && Date.now() - cached.checkedAt < 60_000) return { inserted: 0 }
  const db = await getDb()
  const write = (sql: string, args: unknown[]) => withStatsWrite(() => db.run(sql, args as any[]))
  // Statements that rewrite accounting columns (model, attribution, subagent)
  // mark the session dirty in the same transaction, and only when a row
  // actually changed — the steady-state no-op UPDATE must not queue a refresh.
  const rewrite = (sql: string, args: unknown[]) =>
    withStatsWrite(async () => {
      await db.run('BEGIN')
      try {
        const res = await db.run(sql, args as any[])
        if (Number(res.rowsChanged) > 0) {
          const dirty = markDirtySql([path.basename(filePath, '.jsonl')])
          await db.run(dirty.sql, dirty.params)
        }
        await db.run('COMMIT')
      } catch (err) {
        await db
          .run('ROLLBACK')
          .catch((error) => warnLog('jsonl-sweeper rewrite rollback failed', { error: String(error) }))
        throw err
      }
    })
  const saveOffset = async (offset: number) =>
    db.run(SQL_UPSERT_OFFSET, [
      filePath,
      offset,
      size,
      new Date().toISOString(),
      stat.mtimeMs,
      identity,
      PROJECTION_VERSION,
      JSON.stringify(projection.state),
      await offsetAnchor(filePath, offset),
    ])
  const remember = () => {
    unchanged.delete(filePath)
    unchanged.set(filePath, { signature, attribution, checkedAt: Date.now() })
    if (unchanged.size > UNCHANGED_LIMIT) unchanged.delete(unchanged.keys().next().value!)
  }

  const offsetRows = (await db.runAndReadAll(SQL_GET_OFFSET, [filePath])).getRowObjects() as Array<{
    last_offset: bigint | number
    last_size: bigint | number
    last_mtime: number | null
    file_identity: string | null
    projection_version: number | null
    projection_state: string | null
    offset_anchor: string | null
  }>
  const offsetRow = offsetRows[0]
  let startByte = offsetRow ? Number(offsetRow.last_offset ?? 0) : 0
  const rewritten =
    offsetRow &&
    (Number(offsetRow.last_size ?? 0) > size ||
      (offsetRow.file_identity != null && offsetRow.file_identity !== identity) ||
      (offsetRow.last_mtime != null &&
        Number(offsetRow.last_mtime) !== stat.mtimeMs &&
        Number(offsetRow.last_size) === size))
  // Rewritten in place and grown past the old size: the same file and a
  // larger size, but the bytes before the cursor are no longer those read.
  const moved =
    !rewritten &&
    startByte > 0 &&
    offsetRow?.offset_anchor != null &&
    offsetRow.offset_anchor !== (await offsetAnchor(filePath, startByte))
  if (rewritten || moved || Number(offsetRow?.projection_version) !== PROJECTION_VERSION) {
    // File shrank — most likely truncate / external rewrite. Re-scan.
    startByte = 0
  }
  const projection = new EngineCostProjection(
    startByte && offsetRow?.projection_state ? (JSON.parse(offsetRow.projection_state) as CostState) : undefined,
  )
  const sessionId = path.basename(filePath, '.jsonl')
  if (startByte === 0) {
    await withStatsWrite(async () => {
      await db.run('BEGIN')
      try {
        for (const table of [
          'jsonl_events',
          'engine_costs',
          'engine_cost_allocations',
          'engine_usage_groups',
          'engine_cost_groups',
        ]) {
          await db.run(`DELETE FROM ${table} WHERE session_id = ?`, [sessionId])
        }
        const dirty = markDirtySql([sessionId])
        await db.run(dirty.sql, dirty.params)
        await db.run(
          `UPDATE session_tokens SET title = NULL, last_context = 0,
          compact_boundaries = 0, pre_boundary_snapshots = '[]', context_tokens = 0 WHERE session_id = ?`,
          [sessionId],
        )
        await saveOffset(0)
        await db.run('COMMIT')
      } catch (err) {
        await db.run('ROLLBACK')
        throw err
      }
    })
  }

  // Resolve token attribution from (a) existing session_tokens row, or
  // (b) slug-derived UUID match. Slug is authoritative when session_tokens
  // is empty/legacy (token_id=''). For real bridge JSONLs (subagent files
  // included), auto-INSERT a session_tokens row so the soft-delete model
  // works uniformly.
  const slug = path.basename(info.isSubagent ? path.resolve(filePath, '../../..') : path.dirname(filePath))
  const slugInfo = await tokenInfoFromSlug(db, slug)
  const tokenRows = (await db.runAndReadAll(SQL_LOOKUP_TOKEN, [sessionId])).getRowObjects() as Array<{
    token_id: string | null
    user_name: string | null
    deleted: number | bigint | null
  }>
  const tokenRow = tokenRows[0]

  // Prefer existing session_tokens.user_name when set; fall back to slug.
  const userName =
    tokenRow?.user_name && tokenRow.user_name.length > 0 ? tokenRow.user_name : (slugInfo?.userName ?? null)
  // For token_id, slug UUID is authoritative — heal '' rows.
  const tokenId = slugInfo?.tokenId ?? (tokenRow?.token_id && tokenRow.token_id.length > 0 ? tokenRow.token_id : null)

  // Auto-create the session_tokens row for any non-subagent JSONL whose
  // slug carries a known token UUID. Subagent files share the parent
  // session's mapping — they don't get their own row. Skipping subagents
  // also keeps Sessions cardinality clean.
  if (slugInfo && !info.isSubagent) {
    if (!tokenRow) {
      // Commit the session, owner roster and rollup invalidation together.
      await writeSessionToken(db, sessionId, async () => {
        await db.run(SQL_ENSURE_SESSION_TOKEN, [
          sessionId,
          slugInfo.tokenId,
          slugInfo.userName,
          new Date().toISOString(),
        ])
        const dirty = markDirtySql([sessionId])
        if (dirty.params.length) await db.run(dirty.sql, dirty.params)
      })
    } else if (!tokenRow.token_id || tokenRow.token_id.length === 0) {
      // Heal the legacy '' rows that the old backfill produced.
      await write(SQL_REFRESH_SESSION_TOKEN, [slugInfo.tokenId, sessionId])
    }
  }

  const subFlag = info.isSubagent ? 1 : 0
  const attribution = JSON.stringify([tokenId, userName, subFlag, info.parentSessionId])
  // A periodic attribution check must not run an UPDATE over every unchanged
  // historical session when the mapping itself has not changed.
  if (cached?.signature !== signature || cached.attribution !== attribution)
    await rewrite(SQL_APPLY_TOKEN_AND_SUBAGENT, [tokenId, userName, subFlag, info.parentSessionId, sessionId])

  if (startByte >= size) {
    // Only touch jsonl_offsets when the position actually moved — an
    // unconditional upsert on every idle sweep is more needless MVCC churn.
    if (
      !offsetRow ||
      Number(offsetRow.last_offset ?? -1) !== size ||
      Number(offsetRow.last_size ?? -1) !== size ||
      offsetRow.file_identity !== identity ||
      offsetRow.last_mtime !== stat.mtimeMs
    ) {
      await withStatsWrite(() => saveOffset(size))
    }
    remember()
    if (startByte === 0) scheduleRollupDrain()
    return { inserted: 0 }
  }
  // The unread range is STREAMED (fd.read into a fixed buffer, byte-framed
  // lines, see jsonl-lines.ts) — never loaded whole. An unread tail is not
  // "<100KB": after a restart it is the entire transcript, and eight workers
  // each holding a 100+ MiB Buffer, its string and its line array was a
  // multi-GiB spike on the server's only process.

  // DuckDB transaction wrapper — flush a buffer of N rows atomically.
  // The pre-DuckDB SQLite path used `db.transaction(fn)(rows)` for the
  // same effect; here we explicitly BEGIN / COMMIT around the per-row
  // INSERT … ON CONFLICT DO NOTHING so the 500-row buffer is one unit.
  // (Appender API would be faster but bypasses ON CONFLICT — see header
  // comment for tradeoff. Idempotency wins for the incremental path.)
  async function insertMany(buffered: unknown[][], upTo: number): Promise<void> {
    const rows = dedupeByUuid(buffered)
    const stale = phantoms
    phantoms = []
    const costs = dedupeByUuid(costBuffer)
    costBuffer = []
    const groups = groupBuffer.splice(0)
    const usageGroups = usageGroupBuffer.splice(0)
    const services = legacyServices.splice(0)
    await withStatsWrite(async () => {
      await db.run('BEGIN')
      try {
        for (let i = 0; i < stale.length; i += INSERT_CHUNK_ROWS) {
          const chunk = stale.slice(i, i + INSERT_CHUNK_ROWS)
          await db.run(deletePhantomItemsSql(chunk.length), chunk)
        }
        // One multi-row statement per chunk instead of one round trip per row:
        // per-row INSERTs held the single write lock ~10 ms per row, i.e.
        // minutes per large transcript, stalling every other writer.
        for (let i = 0; i < rows.length; i += INSERT_CHUNK_ROWS) {
          const chunk = rows.slice(i, i + INSERT_CHUNK_ROWS)
          await db.run(insertEventsSql(chunk.length), chunk.flat() as any[])
        }
        for (let i = 0; i < costs.length; i += INSERT_CHUNK_ROWS) {
          const chunk = costs.slice(i, i + INSERT_CHUNK_ROWS)
          await db.run(insertEngineCostsSql(chunk.length), chunk.flat() as any[])
        }
        if (usageGroups.length) await db.run(insertUsageGroupsSql(usageGroups.length), usageGroups.flat() as any[])
        if (groups.length) await db.run(insertCostGroupsSql(groups.length), groups.flat() as any[])
        if (services.length)
          await db.run(
            `UPDATE jsonl_events SET type = 'service' WHERE session_id = ? AND uuid IN (${services.map(() => '?').join(',')})`,
            [sessionId, ...services],
          )
        // Same transaction: the rollup can never miss a committed batch. An
        // engine's cost line marks its session too: readers cached by the
        // rollup revision then see it.
        // Appended rows refresh their sessions from the rows' time on; deleted
        // phantoms, cost lines and retyped services refresh the whole session.
        const appended = markRowsDirtySql(rows.map((r) => r[0] as string))
        if (appended.params.length) await db.run(appended.sql, appended.params)
        const dirty = markDirtySql(stale.length || costs.length || services.length ? [sessionId] : [])
        if (dirty.params.length) await db.run(dirty.sql, dirty.params)
        if (!info.isSubagent) await persistMeta()
        // The projection state and its cursor commit with exactly these rows.
        // A crash resumes before or after the batch, never in its middle.
        await saveOffset(upTo)
        await db.run('COMMIT')
      } catch (err) {
        try {
          await db.run('ROLLBACK')
        } catch (error) {
          warnLog('jsonl-sweeper insert rollback failed', { error: String(error) })
        }
        throw err
      }
    })
  }

  // Resume per-session metadata accumulators from session_tokens so the
  // incremental scan can pick up where the previous sweep left off.
  // Stored columns become the single source of truth for the dashboard
  // sessions endpoint — no JSONL re-reading at request time.
  const metaRows = (await db.runAndReadAll(SQL_GET_SESSION_META, [sessionId])).getRowObjects() as Array<{
    title: string | null
    last_context: number | bigint | null
    compact_boundaries: number | bigint | null
    pre_boundary_snapshots: string | null
  }>
  // A scan from byte 0 (new file, rewrite, or an offset reset by a migration)
  // derives the metadata afresh: resuming the stored accumulators would count
  // every compact boundary of the file a second time.
  const metaRow = rewritten || startByte === 0 ? undefined : metaRows[0]
  // Full scan of a codex transcript: its item lines may have left phantom rows.
  const healPhantoms = startByte === 0
  let phantoms: string[] = []
  let metaTitle: string | null = metaRow?.title ?? null
  let metaCompactBoundaries: number = Number(metaRow?.compact_boundaries ?? 0)
  let metaPreBoundarySnapshots: number[] = (() => {
    try {
      return JSON.parse(metaRow?.pre_boundary_snapshots ?? '[]') as number[]
    } catch (error) {
      warnLog('jsonl-sweeper boundary metadata invalid', {
        error: error instanceof Error ? error.name : 'parse failed',
      })
      return []
    }
  })()
  // peakInSegment continues across sweep runs — was last_context from
  // previous sweep (peak so far in the current segment).
  let metaPeakInSegment: number = Number(metaRow?.last_context ?? 0)
  let metaTitleChanged = false

  let inserted = 0
  let buffer: unknown[][] = []
  // An engine's own cost lines (engine-costs.ts), committed with the rows.
  let costBuffer: unknown[][] = []
  const groupBuffer: unknown[][] = []
  const usageGroupBuffer: unknown[][] = []
  const legacyServices: string[] = []
  // Uuids of the records Bridge wrote into this Claude transcript.
  const bridgeRecords = new Set<string>()
  // Durable cursor: the byte just past the last line whose rows (and the
  // session metadata derived so far) are committed. A torn last line is never
  // consumed, so the record completes on a later sweep instead of being lost.
  let consumed = startByte
  let lastCheckpoint = startByte
  const checkpoint = async (upTo: number): Promise<void> => {
    if (upTo === lastCheckpoint) return
    await insertMany(buffer, upTo)
    inserted += buffer.length
    buffer = []
    lastCheckpoint = upTo
  }
  const persistMeta = async (): Promise<void> => {
    const conversationContext = metaPeakInSegment + metaPreBoundarySnapshots.reduce((a, b) => a + b, 0)
    await db.run(SQL_UPDATE_SESSION_META, [
      metaTitleChanged ? metaTitle : null,
      metaPeakInSegment,
      metaCompactBoundaries,
      JSON.stringify(metaPreBoundarySnapshots),
      conversationContext,
      sessionId,
    ])
  }
  for await (const rawLine of readJsonlLines(filePath, { start: startByte, end: size })) {
    if (consumed - startByte >= maxBytes) break
    // Bounded transactions on EVERY path (the tool_result branch used to
    // `continue` past the size check and grow one transaction without limit).
    if (
      buffer.length +
        phantoms.length +
        costBuffer.length +
        usageGroupBuffer.length +
        groupBuffer.length +
        legacyServices.length >=
        SWEEP_BATCH_ROWS ||
      rawLine.start - lastCheckpoint >= SWEEP_BATCH_BYTES
    ) {
      await checkpoint(consumed)
    }
    const line = rawLine.text
    let e: any
    try {
      e = JSON.parse(line)
    } catch (error) {
      debugLog('jsonl-sweeper JSON line incomplete or invalid', {
        error: error instanceof Error ? error.name : 'parse failed',
      })
      if (!rawLine.terminated) break // still being written — retry next sweep
      consumed = rawLine.end
      continue
    }
    consumed = rawLine.end
    if (!isTranscriptRecord(e)) continue
    const legacy = (projection.state.legacyUsage ??= {})
    const service = legacyServiceUsage(legacy, e)
    if (service) {
      legacyServices.push(service)
      metaPeakInSegment = legacy.contextBefore ?? 0
    }
    if (isEngineUsageLine(e)) legacy.contextBefore = metaPeakInSegment
    // Capture per-session metadata from auxiliary entry types — they
    // don't go into jsonl_events but drive the sessions list UI.
    // Precedence: custom-title > ai-title > first user message fallback.
    if (e?.type === 'ai-title' && typeof e.aiTitle === 'string' && e.aiTitle) {
      if (projection.state.titleSource !== 'custom') {
        if (e.aiTitle !== metaTitle) {
          metaTitle = e.aiTitle
          metaTitleChanged = true
        }
        projection.state.titleSource = 'ai'
      }
      continue
    }
    if (e?.type === 'custom-title' && typeof e.customTitle === 'string' && e.customTitle) {
      if (e.customTitle !== metaTitle) {
        metaTitle = e.customTitle
        metaTitleChanged = true
      }
      projection.state.titleSource = 'custom'
      continue
    }
    if (e?.type === 'system' && e.subtype === 'compact_boundary') {
      metaCompactBoundaries++
      if (metaPeakInSegment > 0) metaPreBoundarySnapshots.push(metaPeakInSegment)
      metaPeakInSegment = 0
      continue
    }
    const engine = lineEngine(e)
    // Persisted UUIDs make a resumed projection idempotent too. This lookup
    // is per input record, independent of the conversation's total length.
    if (isEngineUsageLine(e) || e.subtype === 'engine_cost') {
      const table = isEngineUsageLine(e) ? 'engine_usage_groups' : 'engine_costs'
      const seen = (await db.runAndReadAll(`SELECT uuid FROM ${table} WHERE uuid = ?`, [e.uuid ?? ''])).getRowObjects()
      if (!seen.length) {
        const ownCost = projection.accept(e)
        if (projection.usage && isValidIso(e.timestamp)) {
          const u = projection.usage
          usageGroupBuffer.push([u.uuid, sessionId, u.group, e.timestamp, engine, u.tokens])
        }
        if (ownCost && isValidIso(ownCost.timestamp)) {
          costBuffer.push([ownCost.uuid, sessionId, ownCost.timestamp, engine, ownCost.usd, ownCost.estimated])
          groupBuffer.push([ownCost.uuid, sessionId, ownCost.group, ownCost.tokens, ownCost.count])
        }
      }
      if (e.subtype === 'engine_cost') continue
    }
    const nativeContext = engineContextOf(e)
    if (nativeContext !== null) {
      metaPeakInSegment = nativeContext
      continue
    }
    // A codex response's tokens: the one row that bills it (engine-accounting.ts).
    const usageLine = isEngineUsageLine(e)
    const type = usageLine ? (isServiceUsage(e) ? 'service' : 'assistant') : e.type
    if (type !== 'user' && type !== 'assistant' && type !== 'service') continue
    const uuid = e.uuid
    if (typeof uuid !== 'string') continue
    // Another engine's turns Bridge gave a Claude session: counted where they
    // happened, not as Claude's. Their tool results follow them in the file.
    if (isBridgeRecord(e)) {
      bridgeRecords.add(uuid)
      continue
    }
    if (type === 'user' && typeof e.parentUuid === 'string' && bridgeRecords.has(e.parentUuid)) {
      const c = e.message?.content
      if (Array.isArray(c) && c.some((b: any) => b?.type === 'tool_result')) {
        bridgeRecords.add(uuid)
        continue
      }
    }
    const tsStr = e.timestamp
    if (typeof tsStr !== 'string' || !isValidIso(tsStr)) continue

    if (type === 'user') {
      // Skip auto-injected tool_result + meta + caveat/interrupt markers.
      if (e.isMeta) continue
      const c = e.message?.content
      const isToolResult = Array.isArray(c) && c.some((b: any) => b?.type === 'tool_result')
      if (isToolResult) {
        // Tool result — keep as 'tool_result' so we can count tool work.
        const toolUseId = Array.isArray(c)
          ? (c.find((b: any) => b?.type === 'tool_result') as any)?.tool_use_id
          : undefined
        buffer.push([uuid, sessionId, tsStr, 'tool_result', null, 0, 0, 0, 0, null, toolUseId ?? null, 0, engine])
        continue
      }
      const text =
        typeof c === 'string'
          ? c
          : Array.isArray(c)
            ? c
                .filter((b: any) => b?.type === 'text')
                .map((b: any) => b.text || '')
                .join('\n')
            : ''
      const trimmed = text.trim()
      if (!trimmed) continue
      if (trimmed.startsWith('[Caveat:')) continue
      if (trimmed === '[Request interrupted by user]') continue
      if (trimmed === '[Request interrupted by user for tool use]') continue
      if (trimmed === '[Skipped by user]') continue
      // Fallback title — first real user message, truncated. CLI only
      // generates ai-title via Haiku side-quest for non-trivial chats,
      // and OSC-title race may miss the UPDATE before cliConversationId
      // is set. Without this, the dashboard sessions list shows blank
      // for short test chats (e.g. "test", "авпавпва") forever.
      if (!metaTitle) {
        metaTitle = trimmed.slice(0, 60).replace(/\s+/g, ' ').trim()
        if (metaTitle) metaTitleChanged = true
      }
      // model left NULL — backfilled per-session below from next assistant.
      // hour/day are NULL — clients group by local TZ from `timestamp`.
      buffer.push([uuid, sessionId, tsStr, 'user', null, 0, 0, 0, 0, null, null, 0, engine])
    } else {
      // assistant — store raw token components separately so SQL doesn't
      // double-count when summing input + cache_read + cache_write.
      const model: string | undefined = e.model ?? e.message?.model
      const messageId: string | undefined = usageLine ? uuid : e.message?.id
      const content = e.message?.content
      if (Array.isArray(content)) {
        let toolIdx = 0
        for (const b of content) {
          if (b?.type === 'tool_use' && b.name) {
            const toolUuid = `${uuid}#tool${toolIdx++}`
            buffer.push([
              toolUuid,
              sessionId,
              tsStr,
              'tool_use',
              model || null,
              0,
              0,
              0,
              0,
              b.name,
              messageId ?? null,
              0,
              engine,
            ])
          }
        }
      }
      // A codex item line is content only: its response is billed by a usage line.
      if (isUsagelessItemLine(e)) {
        if (healPhantoms) phantoms.push(uuid)
        continue
      }
      const usage: UsageBlock | undefined = e.usage ?? e.message?.usage
      const inT = usage?.input_tokens ?? 0
      const outT = usage?.output_tokens ?? 0
      const cacheR = usage?.cache_read_input_tokens ?? 0
      const cacheW = usage?.cache_creation_input_tokens ?? 0
      // Track peak effective input (input + cache_read + cache_write)
      // within the current segment. <synthetic> rows would tank the peak
      // (zero-token usage stubs) — skip them.
      if (model !== '<synthetic>' && !isServiceUsage(e)) {
        const eff = inT + cacheR + cacheW
        if (eff > metaPeakInSegment) metaPeakInSegment = eff
      }
      buffer.push([
        uuid,
        sessionId,
        tsStr,
        type,
        model || null,
        inT,
        outT,
        cacheR,
        cacheW,
        null,
        messageId ?? null,
        Math.max(0, Math.min(cacheW, usage?.cache_creation?.ephemeral_1h_input_tokens ?? 0)),
        engine,
      ])
    }
  }
  await checkpoint(consumed)

  // Backfill once the current snapshot is caught up, rather than repeating
  // the next-assistant lookup over the growing session after every slice.
  try {
    if (consumed >= size) await rewrite(SQL_FILL_USER_MODELS, [sessionId])
  } catch (err) {
    warnLog('fillUserModels failed', { sessionId, error: String(err) })
  }

  // Re-apply token + subagent flag in case the live onConversationId
  // callback raced with this sweep and inserted session_tokens mid-flight.
  const tokenRowsAfter = (await db.runAndReadAll(SQL_LOOKUP_TOKEN, [sessionId])).getRowObjects() as Array<{
    token_id: string | null
    user_name: string | null
  }>
  const tokenRowAfter = tokenRowsAfter[0]
  const userNameAfter =
    tokenRowAfter?.user_name && tokenRowAfter.user_name.length > 0
      ? tokenRowAfter.user_name
      : (slugInfo?.userName ?? null)
  const tokenIdAfter =
    slugInfo?.tokenId ?? (tokenRowAfter?.token_id && tokenRowAfter.token_id.length > 0 ? tokenRowAfter.token_id : null)
  await rewrite(SQL_APPLY_TOKEN_AND_SUBAGENT, [tokenIdAfter, userNameAfter, subFlag, info.parentSessionId, sessionId])

  // Persist accumulated session metadata (only for non-subagent files —
  // subagents share parent's title etc).
  scheduleRollupDrain()
  if (consumed >= size) remember()
  return { inserted, pending: consumed < size && consumed > startByte }
}

let running = false
let timer: ReturnType<typeof setInterval> | null = null
let generation = 0

// Only one historical slice is active. Live accounting and replay remain
// independent; all database writes still use withStatsWrite.
export async function sweepAll(): Promise<{ files: number; inserted: number }> {
  if (running) return { files: 0, inserted: 0 }
  running = true
  const gen = generation
  let files = 0
  let inserted = 0
  try {
    // Keep paths only, never transcript bodies. Main sessions run before lazy
    // subagent accounting; each file gets one bounded turn per round.
    const collected: JsonlFileInfo[] = []
    for await (const info of listJsonlFiles()) collected.push(info)
    // Before the first slice, so codex transcripts are read from byte 0.
    const reset = await rescanCodexTranscriptsOnce(collected.filter((f) => !f.isSubagent).map((f) => f.path)).catch(
      (err) => {
        warnLog('codex transcript rescan failed', { error: String(err) })
        return [] as string[]
      },
    )
    // A reset file is unchanged on disk but must be read again from byte 0.
    for (const file of reset) unchanged.delete(file)
    const stated: Array<{ info: JsonlFileInfo; mtimeMs: number }> = []
    // Bound filesystem work as well as content buffers: no unbounded stat fanout.
    for (const info of collected) {
      try {
        const mtimeMs = (await fsp.stat(info.path)).mtimeMs
        stated.push({ info, mtimeMs })
      } catch (error) {
        debugLog('jsonl-sweeper queued file unavailable', { error: String(error) })
      }
    }
    stated.sort((a, b) => Number(a.info.isSubagent) - Number(b.info.isSubagent) || b.mtimeMs - a.mtimeMs)
    let queue = stated.map((d) => d.info)

    // Round-robin complete-line slices. Subagents are discovered eagerly but
    // their content is opened lazily here, never by the UI's reader subscription.
    while (queue.length > 0 && gen === generation) {
      const next: JsonlFileInfo[] = []
      for (const info of queue) {
        if (gen !== generation) break
        const r = await processOneFile(info, SWEEP_SLICE_BYTES).catch((err) => {
          warnLog('jsonl-sweeper processOneFile failed', {
            path: info.path,
            error: err instanceof Error ? err.message : String(err),
          })
          return { inserted: 0 }
        })
        files++
        inserted += r.inserted
        if ('pending' in r && r.pending) next.push(info)
        if (r.inserted > 0 || ('pending' in r && r.pending))
          await new Promise((resolve) => setTimeout(resolve, SWEEP_PAUSE_MS))
      }
      queue = next
    }
  } finally {
    running = false
  }
  if (inserted > 0 || files > 0) {
    debugLog('jsonl-sweeper run', { files, inserted })
  }
  return { files, inserted }
}

/** Sweep ONE specific JSONL file (live-mode trigger from JsonlWatcher
 *  on every append). Bypasses the running-flag so it can run in
 *  parallel with sweepAll's bulk pass. processOneFile itself is
 *  idempotent on uuid (INSERT … ON CONFLICT DO NOTHING) and on offset
 *  (last_offset advances atomically), so concurrent invocations on
 *  different files are safe. */
export async function sweepOneByPath(
  filePath: string,
  isSubagent = false,
  parentSessionId: string | null = null,
  maxBytes = SWEEP_SLICE_BYTES,
): Promise<SweepResult> {
  return processOneFile({ path: filePath, isSubagent, parentSessionId }, maxBytes).catch((err) => {
    warnLog('sweepOneByPath failed', { filePath, error: String(err) })
    return { inserted: 0 }
  })
}

export function startJsonlSweeper(intervalMs = 5 * 60_000): void {
  // Initial catch-up on boot — fire-and-forget, don't block server start.
  // session_tokens auto-populates inside processOneFile via tokenInfoFromSlug.
  sweepAll().catch((err) => warnLog('initial sweep failed', { error: String(err) }))
  if (timer) clearInterval(timer)
  timer = setInterval(() => {
    sweepAll().catch((err) => warnLog('periodic sweep failed', { error: String(err) }))
  }, intervalMs)
}

export function stopJsonlSweeper(): void {
  generation++
  if (timer) {
    clearInterval(timer)
    timer = null
  }
}
