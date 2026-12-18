import { testDirectorySync } from '../../../../test-support/test-directory.mts'
// Тянет logging → потоковый прокси → @peculiar/x509 → tsyringe (нужен reflect).
import 'reflect-metadata'

import { readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * INC-2026-0078: replay used to re-insert one request row per historical user
 * message on every resume/reattach (new id, the resuming PTY session and user).
 * The one-time cleanup keeps the original row of each (timestamp, message) and
 * nothing else. Real DuckDB in an isolated directory.
 */

vi.mock('../../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn(), infoLog: vi.fn() }))
vi.mock('../../logging/lifecycle', () => ({ lifecycleLog: vi.fn() }))

// A file owns one database. Re-importing the application and rebuilding every
// schema for each case tested startup speed rather than dedupe correctness.
const dir = testDirectorySync(join(tmpdir(), 'inc-0078-dedupe-'))
const cwd = vi.spyOn(process, 'cwd').mockReturnValue(dir)
const lc = await import('./lifecycle')
const crud = await import('./crud')
const dd = await import('./requests-dedupe')
await lc.initStatsDb()

beforeEach(async () => {
  const db = await lc.getDb()
  await db.run('DELETE FROM requests')
  await db.run('DELETE FROM settings WHERE key IN (?, ?)', [
    dd.REQUESTS_DEDUPE_FLAG,
    'requests_replay_dedupe_v1_attempts',
  ])
  for (const name of backupFiles()) rmSync(join(dir, 'data', name))
})

afterEach(() => {
  vi.restoreAllMocks()
})

afterAll(async () => {
  await lc.closeDb()
  cwd.mockRestore()
  rmSync(dir, { recursive: true, force: true })
})

let k = 0
const enoughSpace = { free: async () => Number.MAX_SAFE_INTEGER }
const backupFiles = () =>
  readdirSync(join(dir, 'data'))
    .filter((name) => name.startsWith('proxy.pre-dedupe-'))
    .sort()
async function input(user: string, session: string, ts: string, text: string): Promise<void> {
  await crud.insertRequest({
    id: `r-${++k}`,
    timestamp: new Date(ts),
    endpoint: 'pty',
    method: 'INPUT',
    model: '',
    pluginId: 'pty',
    userName: user,
    durationMs: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    toolsUsed: [],
    status: 'success',
    statusCode: 200,
    isUserRequest: true,
    userMessage: text,
    sessionKey: session,
  } as never)
}

async function rows(): Promise<
  Array<{ user_name: string; session_key: string; timestamp: string; user_message: string }>
> {
  const db = await lc.getDb()
  return (
    await db.runAndReadAll(
      `SELECT user_name, session_key, timestamp, user_message FROM requests WHERE endpoint = 'pty' ORDER BY timestamp, rowid`,
    )
  ).getRowObjects() as never
}

describe('one-time cleanup of replay-duplicated user inputs', () => {
  it('keeps originals and genuine repeats, drops replay copies, then is a no-op', async () => {
    // Originals, live, by alice in session s1. "again" is genuinely sent twice.
    await input('alice', 's1', '2026-10-01T10:00:00.000Z', 'hello')
    await input('alice', 's1', '2026-10-01T10:05:00.000Z', 'again')
    await input('alice', 's1', '2026-10-01T10:09:00.000Z', 'again')
    // Three resumes replayed the history: copies under new PTY sessions — one
    // of them by another user who resumed the conversation.
    for (const [user, session] of [
      ['alice', 's2'],
      ['bob', 's3'],
      ['alice', 's4'],
    ]) {
      await input(user!, session!, '2026-10-01T10:00:00.000Z', 'hello')
      await input(user!, session!, '2026-10-01T10:05:00.000Z', 'again')
      await input(user!, session!, '2026-10-01T10:09:00.000Z', 'again')
    }
    expect((await rows()).length).toBe(12)

    const r = await dd.dedupeReplayedRequests(enoughSpace)
    expect(r).toMatchObject({ status: 'done', deleted: 9 })
    expect(backupFiles()).toEqual(['proxy.pre-dedupe-v1.duckdb'])
    const left = await rows()
    expect(left.map((x) => [x.user_name, x.session_key, x.user_message])).toEqual([
      ['alice', 's1', 'hello'],
      ['alice', 's1', 'again'],
      ['alice', 's1', 'again'],
    ])

    expect(await dd.dedupeReplayedRequests()).toMatchObject({ status: 'already-done', deleted: 0 })
    await dd.pruneRequestsDedupeBackup()
    expect(backupFiles()).toEqual(['proxy.pre-dedupe-v1.duckdb'])
    const db = await lc.getDb()
    await db.run('UPDATE settings SET value = ? WHERE key = ?', ['2020-01-01T00:00:00.000Z', dd.REQUESTS_DEDUPE_FLAG])
    writeFileSync(join(dir, 'data', 'proxy.pre-dedupe-123.duckdb'), 'old operator snapshot')
    await dd.pruneRequestsDedupeBackup()
    expect(backupFiles()).toEqual(['proxy.pre-dedupe-123.duckdb'])
  })

  it('skips (and retries later) when the disk cannot hold the backup', async () => {
    const db = await lc.getDb()
    const r = await dd.dedupeReplayedRequests({ free: async () => 0 })
    expect(r.status).toBe('skipped-no-space')
    expect(backupFiles()).toEqual([])
    const flag = (
      await db.runAndReadAll(`SELECT * FROM settings WHERE key = ?`, [dd.REQUESTS_DEDUPE_FLAG])
    ).getRowObjects()
    expect(flag).toEqual([])
  })

  it('clears incomplete copies after a copy error and enforces a durable attempt limit', async () => {
    const conn = await lc.getDbForMaintenance()
    const run = conn.run.bind(conn)
    const spy = vi.spyOn(conn, 'run').mockImplementation(async (sql, ...args) => {
      if (sql.startsWith('COPY FROM DATABASE')) throw new Error('IO Error: synthetic copy failure')
      return run(sql, ...args)
    })
    for (let n = 0; n < 3; n++) {
      expect(await dd.dedupeReplayedRequests(enoughSpace)).toMatchObject({ status: 'failed' })
      expect(backupFiles()).toEqual([])
    }
    expect(spy.mock.calls.filter(([sql]) => sql.startsWith('COPY FROM DATABASE'))).toHaveLength(3)
    spy.mockRestore()
    await lc.closeDb()
    await lc.initStatsDb()
    expect(await dd.dedupeReplayedRequests(enoughSpace)).toMatchObject({ status: 'attempt-limit' })
    expect(backupFiles()).toEqual([])
  })

  it('rolls back a failed delete and keeps exactly one recovery copy across attempts', async () => {
    const ts = '2026-10-01T10:00:00.000Z'
    await input('alice', 's1', ts, 'hello')
    await input('alice', 's2', ts, 'hello')
    const conn = await lc.getDbForMaintenance()
    const run = conn.run.bind(conn)
    const spy = vi.spyOn(conn, 'run').mockImplementation(async (sql, ...args) => {
      if (sql.startsWith('INSERT INTO settings') && Array.isArray(args[0]) && args[0][0] === dd.REQUESTS_DEDUPE_FLAG) {
        throw new Error('IO Error: synthetic failure after delete')
      }
      return run(sql, ...args)
    })
    expect(await dd.dedupeReplayedRequests(enoughSpace)).toMatchObject({ status: 'failed' })
    spy.mockRestore()
    expect(await rows()).toHaveLength(2)
    await dd.pruneRequestsDedupeBackup()
    expect(await dd.dedupeReplayedRequests(enoughSpace)).toMatchObject({ status: 'blocked-backup' })
    expect(backupFiles()).toEqual(['proxy.pre-dedupe-v1.duckdb'])
  })

  it('blocks if a crash left a partial snapshot and touches neither that file nor legacy copies', async () => {
    writeFileSync(join(dir, 'data', 'proxy.pre-dedupe-123.duckdb'), 'legacy')
    writeFileSync(join(dir, 'data', 'proxy.pre-dedupe-v1.partial.duckdb'), 'interrupted')
    expect(await dd.dedupeReplayedRequests(enoughSpace)).toMatchObject({ status: 'blocked-backup' })
    expect(backupFiles()).toEqual(['proxy.pre-dedupe-123.duckdb', 'proxy.pre-dedupe-v1.partial.duckdb'])
  })
})
