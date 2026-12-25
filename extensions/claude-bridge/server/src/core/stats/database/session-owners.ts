// Постоянный roster: одна строка на владельца живых session_tokens.
// Изменение сессии и её вклад в roster коммитятся одной транзакцией.
import type { DuckDBConnection } from '@duckdb/node-api'
import { transaction } from './transaction'
import { withStatsWrite } from './write-lock'
import { markOwnerDirty } from './usage-owner'
import { scheduleRollupDrain } from './rollup'

interface SessionOwner {
  user_name: string
  first_seen: string
  last_seen: string
}

// Read-through SQL can still wait behind DuckDB's checkpoint at COMMIT.
// Publish this small snapshot only after the owning transaction commits;
// opening/reopening the database reloads it from the durable owner table.
let owners = new Map<string, SessionOwner>()
let loads = 0
/** How often the row of a session was written since the owners were loaded. */
const writes = new Map<string, number>()

/** Changes after a committed write of this session's owner, and of no other:
 *  a new chat must not make the sweeper check every transcript again. */
export function ownerRevision(sessionId: string): string {
  return `${loads}.${writes.get(sessionId) ?? 0}`
}

export function readSessionOwners(): readonly SessionOwner[] {
  return [...owners.values()]
}

function rows(reader: { getRowObjects(): Record<string, unknown>[] }): SessionOwner[] {
  return reader.getRowObjects().map((r) => ({
    user_name: String(r.user_name),
    first_seen: String(r.first_seen),
    last_seen: String(r.last_seen),
  }))
}

export async function initSessionOwners(db: DuckDBConnection): Promise<void> {
  await db.run(`CREATE TABLE IF NOT EXISTS session_owners (
    user_name TEXT PRIMARY KEY, sessions BIGINT NOT NULL,
    first_seen TEXT NOT NULL, last_seen TEXT NOT NULL
  )`)
  await db.run('CREATE INDEX IF NOT EXISTS idx_session_tokens_user ON session_tokens(user_name)')
  const seeded = (await db.runAndReadAll("SELECT value FROM settings WHERE key = 'session_owners_v1'")).getRowObjects()
  if (!seeded.length) {
    await transaction(db, 'session owners seed', async () => {
      await db.run('DELETE FROM session_owners')
      await db.run(`INSERT INTO session_owners
      SELECT user_name, COUNT(*), MIN(created_at), MAX(created_at) FROM session_tokens
      WHERE deleted = 0 AND user_name IS NOT NULL AND user_name != '' GROUP BY user_name`)
      await db.run("INSERT INTO settings (key, value) VALUES ('session_owners_v1', '1')")
    })
  }
  owners = new Map(
    rows(await db.runAndReadAll('SELECT user_name, first_seen, last_seen FROM session_owners')).map((r) => [
      r.user_name,
      r,
    ]),
  )
  loads++
  writes.clear()
}

interface Owner {
  user_name: string
  created_at: string
}

async function owner(db: DuckDBConnection, sessionId: string): Promise<Owner | undefined> {
  const row = (
    await db.runAndReadAll(
      `SELECT user_name, created_at FROM session_tokens
    WHERE session_id = ? AND deleted = 0 AND user_name IS NOT NULL AND user_name != ''`,
      [sessionId],
    )
  ).getRowObjects()[0]
  return row ? { user_name: String(row.user_name), created_at: String(row.created_at) } : undefined
}

/** Только записи, меняющие владельца/created_at/deleted; metadata не затрагивает roster. */
export async function writeSessionToken(
  db: DuckDBConnection,
  sessionId: string,
  write: () => Promise<unknown>,
): Promise<void> {
  await withStatsWrite(async () => {
    const changedOwners = new Set<string>()
    let committedRows: SessionOwner[] = []
    await transaction(db, 'session owner', async () => {
      const before = await owner(db, sessionId)
      await write()
      const after = await owner(db, sessionId)
      if (before?.user_name !== after?.user_name || before?.created_at !== after?.created_at) {
        await markOwnerDirty(db, sessionId)
        if (before) changedOwners.add(before.user_name)
        if (after) changedOwners.add(after.user_name)
        if (before) {
          await db.run('UPDATE session_owners SET sessions = sessions - 1 WHERE user_name = ?', [before.user_name])
          await db.run('DELETE FROM session_owners WHERE user_name = ? AND sessions = 0', [before.user_name])
          // Пересчёт дат нужен только при удалении крайней даты владельца;
          // для небольших владельцев доступен индекс по user_name.
          const boundary = (
            await db.runAndReadAll(
              `SELECT 1 FROM session_owners
            WHERE user_name = ? AND (first_seen = ? OR last_seen = ?)`,
              [before.user_name, before.created_at, before.created_at],
            )
          ).getRowObjects()
          if (boundary.length) {
            await db.run(
              `UPDATE session_owners SET
              first_seen = (SELECT MIN(created_at) FROM session_tokens WHERE user_name = ? AND deleted = 0),
              last_seen = (SELECT MAX(created_at) FROM session_tokens WHERE user_name = ? AND deleted = 0)
              WHERE user_name = ?`,
              [before.user_name, before.user_name, before.user_name],
            )
          }
        }
        if (after) {
          await db.run(
            `INSERT INTO session_owners VALUES (?, 1, ?, ?)
            ON CONFLICT (user_name) DO UPDATE SET sessions = session_owners.sessions + 1,
              first_seen = LEAST(session_owners.first_seen, excluded.first_seen),
              last_seen = GREATEST(session_owners.last_seen, excluded.last_seen)`,
            [after.user_name, after.created_at, after.created_at],
          )
        }
        committedRows = rows(
          await db.runAndReadAll(
            `SELECT user_name, first_seen, last_seen FROM session_owners
            WHERE user_name IN (${[...changedOwners].map(() => '?').join(', ')})`,
            [...changedOwners],
          ),
        )
      }
    })
    writes.set(sessionId, (writes.get(sessionId) ?? 0) + 1)
    if (changedOwners.size) scheduleRollupDrain()
    for (const user of changedOwners) owners.delete(user)
    for (const row of committedRows) owners.set(row.user_name, row)
  })
}

/** Everything stored under a user's name moves to the new one: chats, spend,
 *  requests, errors and tool observations. `rename` changes the user itself. */
export async function renameSessionOwner(
  db: DuckDBConnection,
  from: string,
  to: string,
  rename: () => Promise<unknown>,
): Promise<void> {
  await withStatsWrite(async () => {
    const renamed = await transaction(db, 'session owner rename', async () => {
      await rename()
      // The rollup keeps the name: recompute the user's chats and their subagents.
      await db.run(
        `INSERT INTO stats_rollup_dirty
          SELECT session_id FROM session_tokens WHERE user_name = $1 UNION
          SELECT r.session_id FROM stats_rollup r JOIN session_tokens st ON st.session_id = r.session_key
            WHERE st.user_name = $1 ON CONFLICT DO NOTHING`,
        [from],
      )
      for (const table of ['session_tokens', 'requests', 'api_errors', 'mcp_tool_observations'])
        await db.run(`UPDATE ${table} SET user_name = ? WHERE user_name = ?`, [to, from])
      // The new name can have a history of its own, of a user removed since.
      await db.run('DELETE FROM session_owners WHERE user_name IN (?, ?)', [from, to])
      const reader = await db.runAndReadAll(
        `INSERT INTO session_owners SELECT user_name, COUNT(*), MIN(created_at), MAX(created_at) FROM session_tokens
          WHERE deleted = 0 AND user_name = ? GROUP BY user_name RETURNING user_name, first_seen, last_seen`,
        [to],
      )
      return rows(reader)
    })
    owners.delete(from)
    for (const row of renamed) owners.set(row.user_name, row)
  })
  scheduleRollupDrain()
}

/** Persist the client project with the same ownership transaction as the watcher and sweeper. */
export async function recordDiscoveredSession(
  db: DuckDBConnection,
  conversationId: string,
  tokenId: string,
  userName: string,
  realCwd: string | null,
  titleAtInsert: string | null,
  engine: string,
): Promise<void> {
  // Serialised with the JSONL sweeper, which inserts the same
  // session_tokens row on first sight of the file: two writers on
  // one key would fail a COMMIT, and DuckDB turns that into a
  // process-killing FatalException (stats/database/write-lock.ts).
  await writeSessionToken(db, conversationId, async () => {
    await db.run(
      `INSERT INTO session_tokens (session_id, token_id, user_name, cwd, title, created_at, deleted, engine)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)
       ON CONFLICT (session_id) DO NOTHING`,
      [conversationId, tokenId, userName, realCwd, titleAtInsert, new Date().toISOString(), engine],
    )
    // A sweep can set the token before the watcher supplies the client
    // path. Fill that gap only for the same owner, keeping any saved path.
    await db.run(
      `UPDATE session_tokens
       SET token_id = ?,
           user_name = ?,
           cwd = COALESCE(NULLIF(cwd, ''), ?),
           title = COALESCE(NULLIF(title, ''), ?)
       WHERE session_id = ? AND (token_id IS NULL OR token_id = ''
         OR (token_id = ? AND NULLIF(cwd, '') IS NULL AND ? IS NOT NULL))`,
      [tokenId, userName, realCwd, titleAtInsert, conversationId, tokenId, realCwd],
    )
    // The sweeper may have inserted the row first without an engine.
    await db.run(`UPDATE session_tokens SET engine = ? WHERE session_id = ? AND engine IS NULL`, [
      engine,
      conversationId,
    ])
  })
}
