// Тянет logging → потоковый прокси → @peculiar/x509 → tsyringe (нужен reflect).
import 'reflect-metadata'
import { DuckDBConnection } from '@duckdb/node-api'

import { appendFileSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import fsp from 'node:fs/promises'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { claudeRecords } from '../pty/claude-journal'

/**
 * INC-2026-0078: the sweeper streams the unread range, bounds every write
 * transaction (tool_result rows included), and its byte cursor never passes a
 * record that is still being written. Real DuckDB in an isolated directory.
 */

const batches = vi.hoisted(() => ({ sizes: [] as number[] }))
let insertCalls = 0
vi.mock('./jsonl-batch', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./jsonl-batch')>()
  return {
    ...actual,
    dedupeByUuid: (rows: unknown[][]) => {
      batches.sizes.push(rows.length)
      return actual.dedupeByUuid(rows)
    },
  }
})

let dir = ''
let sweeper: typeof import('./jsonl-sweeper')
let lc: typeof import('./database/lifecycle')

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'inc-0078-sweep-'))
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  vi.resetModules()
  lc = await import('./database/lifecycle')
  sweeper = await import('./jsonl-sweeper')
  await lc.initStatsDb()
  const run = DuckDBConnection.prototype.run
  vi.spyOn(DuckDBConnection.prototype, 'run').mockImplementation(function (this: DuckDBConnection, sql, ...args) {
    if (/INSERT INTO jsonl_events\s/.test(sql)) insertCalls++
    return run.call(this, sql, ...args)
  })
}, 60_000)

afterAll(async () => {
  await lc.closeDb()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

beforeEach(() => {
  batches.sizes.length = 0
  insertCalls = 0
})

let n = 0
const ts = () => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString()
const toolResult = (sid: string) =>
  JSON.stringify({
    type: 'user',
    uuid: `tr-${sid}-${++n}`,
    timestamp: ts(),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${n}`, content: 'ok' }] },
  }) + '\n'
const userText = (sid: string, text: string) =>
  JSON.stringify({ type: 'user', uuid: `u-${sid}-${++n}`, timestamp: ts(), message: { role: 'user', content: text } }) +
  '\n'

function transcript(name: string, content: string): string {
  const d = join(dir, 'projects', 'slug-x')
  mkdirSync(d, { recursive: true })
  const p = join(d, `${name}.jsonl`)
  writeFileSync(p, content)
  return p
}

async function rows(sessionId: string): Promise<number> {
  const db = await lc.getDb()
  const r = (
    await db.runAndReadAll(`SELECT count(*) AS n FROM jsonl_events WHERE session_id = ?`, [sessionId])
  ).getRowObjects()[0] as {
    n: bigint
  }
  return Number(r.n)
}

describe('jsonl sweeper — streamed, bounded, durable', { timeout: 120_000 }, () => {
  it('does not reopen an unchanged transcript after five minutes or a day', async () => {
    const p = transcript('idle-age', userText('idle-age', 'unchanged'))
    await sweeper.sweepOneByPath(p)
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now')
    const open = vi.spyOn(fsp, 'open')
    const read = vi.spyOn(DuckDBConnection.prototype, 'runAndReadAll')
    try {
      for (const age of [300_001, 86_400_000]) {
        clock.mockReturnValue(now + age)
        expect((await sweeper.sweepOneByPath(p)).inserted).toBe(0)
      }
      expect(open).not.toHaveBeenCalled()
      const queries = read.mock.calls.map(([sql]) => sql)
      expect(queries.filter((sql) => sql.includes('FROM jsonl_offsets'))).toEqual([])
      expect(queries.filter((sql) => sql === 'SELECT id, name FROM api_tokens ORDER BY id')).toHaveLength(2)
    } finally {
      read.mockRestore()
      open.mockRestore()
      clock.mockRestore()
    }
  })

  it('rechecks unchanged transcripts when the token roster or committed owner changes', async () => {
    const folder = join(dir, 'projects', 'slug-token-roster-fixture')
    mkdirSync(folder, { recursive: true })
    const p = join(folder, 'owner-change.jsonl')
    writeFileSync(p, userText('owner-change', 'unchanged'))
    await sweeper.sweepOneByPath(p)
    const db = await lc.getDb()
    const attribution = async () =>
      (
        await db.runAndReadAll("SELECT token_id, user_name FROM jsonl_events WHERE session_id = 'owner-change'")
      ).getRowObjects()[0]
    expect(await attribution()).toMatchObject({ token_id: null, user_name: null })
    await db.run('INSERT INTO api_tokens (id, name, plugin_id, token, created_at) VALUES (?, ?, ?, ?, ?)', [
      'token-roster-fixture',
      'fixture-owner',
      'fixture',
      'synthetic-token',
      '2026-01-01T00:00:00Z',
    ])
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 31_000)
    try {
      await sweeper.sweepOneByPath(p)
      expect(await attribution()).toMatchObject({ token_id: 'token-roster-fixture', user_name: 'fixture-owner' })
      const legacy = transcript('committed-owner', userText('committed-owner', 'unchanged'))
      await sweeper.sweepOneByPath(legacy)
      const { writeSessionToken } = await import('./database/session-owners')
      await writeSessionToken(db, 'committed-owner', () =>
        db.run(`INSERT INTO session_tokens (session_id, token_id, user_name, created_at)
          VALUES ('committed-owner', 'fixture-owner-token', 'fixture-new-owner', '2026-01-01')`),
      )
      await sweeper.sweepOneByPath(legacy)
      const owner = (
        await db.runAndReadAll("SELECT token_id, user_name FROM jsonl_events WHERE session_id = 'committed-owner'")
      ).getRowObjects()[0]
      expect(owner).toMatchObject({ token_id: 'fixture-owner-token', user_name: 'fixture-new-owner' })
    } finally {
      clock.mockRestore()
    }
  })

  it('never bills imported prompts or tool results, including a later sweep of their result', async () => {
    const imported = claudeRecords(
      [
        {
          offset: 0,
          end: 1,
          entry: { type: 'user', uuid: 'import-prompt', message: { role: 'user', content: 'Imported title' } },
        },
        {
          offset: 1,
          end: 2,
          entry: {
            type: 'assistant',
            uuid: 'import-call',
            message: { role: 'assistant', content: [{ type: 'tool_use', id: 'call', name: 'Read', input: {} }] },
          },
        },
        {
          offset: 2,
          end: 3,
          entry: {
            type: 'user',
            uuid: 'import-result',
            message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call', content: 'file' }] },
          },
        },
      ] as any,
      { sessionId: 'imported', cwd: dir, model: 'claude-test', parent: null },
    )
    const p = transcript(
      'imported',
      imported
        .slice(0, 2)
        .map((e) => JSON.stringify(e))
        .join('\n') + '\n',
    )
    await sweeper.sweepOneByPath(p)
    expect(await rows('imported')).toBe(0)
    appendFileSync(p, JSON.stringify(imported[2]) + '\n')
    await sweeper.sweepOneByPath(p)
    expect(await rows('imported')).toBe(0)
    appendFileSync(p, userText('imported', 'Real title'))
    await sweeper.sweepOneByPath(p)
    expect(await rows('imported')).toBe(1)
  })
  it('classifies snapshot records by top-level type and indexes nested snapshot payloads exactly once', async () => {
    const record =
      JSON.stringify({
        type: 'assistant',
        uuid: 'nested-snapshot',
        timestamp: ts(),
        message: {
          role: 'assistant',
          model: 'fixture',
          content: [
            {
              type: 'tool_use',
              id: 'nested-tool',
              name: 'Read',
              input: { example: { type: 'file-history-snapshot' } },
            },
          ],
        },
      }) + '\n'
    const p = transcript('nested-snapshot', record + '{"type": "file-history-snapshot", "snapshot": {}}\n')
    await sweeper.sweepOneByPath(p)
    // The assistant record and its tool-use projection both survive.
    expect(await rows('nested-snapshot')).toBe(2)
    expect((await sweeper.sweepOneByPath(p)).inserted).toBe(0)
    expect(await rows('nested-snapshot')).toBe(2)
  })

  it('reindexes an existing version-3 database with a fully stamped EOF cursor', async () => {
    const content =
      JSON.stringify({
        type: 'user',
        uuid: 'v3-nested',
        timestamp: ts(),
        message: { role: 'user', content: 'before' },
        payload: { type: 'file-history-snapshot' },
      }) + '\n'
    const p = transcript('v3-upgrade', content)
    const stamp = statSync(p)
    const db = await lc.getDb()
    // Version 3 had consumed the line without indexing it. The file stamp is
    // current, so only a projection-version migration can restore the record.
    await db.run(
      `INSERT INTO jsonl_offsets
      (file_path, last_offset, last_size, last_scanned_at, last_mtime, file_identity, projection_version, projection_state)
      VALUES (?, ?, ?, ?, ?, ?, 3, NULL)`,
      [
        p,
        stamp.size,
        stamp.size,
        new Date().toISOString(),
        stamp.mtimeMs,
        `${stamp.dev}:${stamp.ino}:${stamp.birthtimeMs}`,
      ],
    )
    expect(await rows('v3-upgrade')).toBe(0)
    expect((await sweeper.sweepOneByPath(p)).inserted).toBe(1)
    expect(await rows('v3-upgrade')).toBe(1)
    const cursor = (
      await db.runAndReadAll('SELECT projection_version, last_offset FROM jsonl_offsets WHERE file_path = ?', [p])
    ).getRowObjects()[0]!
    expect(cursor.projection_version).toBe(4)
    expect(Number(cursor.last_offset)).toBe(stamp.size)
    expect((await sweeper.sweepOneByPath(p)).inserted).toBe(0)
  })

  it('upgrades legacy complete offsets with a durable file stamp before a later rewrite', async () => {
    const content = userText('legacy-stamp', 'before')
    const p = transcript('legacy-stamp', content)
    const before = statSync(p)
    const db = await lc.getDb()
    await db.run('INSERT INTO jsonl_offsets (file_path, last_offset, last_size, last_scanned_at) VALUES (?, ?, ?, ?)', [
      p,
      before.size,
      before.size,
      new Date().toISOString(),
    ])
    // A legacy cursor replays the derived projection once; the source is untouched.
    expect((await sweeper.sweepOneByPath(p)).inserted).toBe(1)
    const stamp = (
      await db.runAndReadAll('SELECT last_mtime, file_identity FROM jsonl_offsets WHERE file_path = ?', [p])
    ).getRowObjects()[0]!
    expect(stamp.last_mtime).toBe(before.mtimeMs)
    expect(stamp.file_identity).toBeTruthy()
    writeFileSync(p, content.replace('before', 'after!'))
    utimesSync(p, before.atime, new Date(before.mtimeMs + 2000))
    expect((await sweeper.sweepOneByPath(p)).inserted).toBe(1)
  })

  it('fills the next real assistant model, including equal timestamps and a later append', async () => {
    const timestamp = '2026-01-01T00:00:00.000Z'
    const record = (uuid: string, type: string, model?: string) =>
      JSON.stringify({ type, uuid, timestamp, message: { role: type, model, content: 'text' } }) + '\n'
    const p = transcript('models', record('model-user', 'user') + record('model-synthetic', 'assistant', '<synthetic>'))
    await sweeper.sweepOneByPath(p)
    const db = await lc.getDb()
    const model = async () =>
      (await db.runAndReadAll("SELECT model FROM jsonl_events WHERE uuid = 'model-user'")).getRowObjects()[0]!.model
    expect(await model()).toBe(null)
    appendFileSync(p, record('model-real', 'assistant', 'real-model'))
    await sweeper.sweepOneByPath(p)
    expect(await model()).toBe('real-model')
  })

  it('never puts more than the batch limit of tool_result rows in one transaction', async () => {
    let body = ''
    for (let i = 0; i < 1200; i++) body += toolResult('s1')
    const p = transcript('s1', body)
    await sweeper.sweepOneByPath(p)
    expect(await rows('s1')).toBe(1200)
    expect(Math.max(...batches.sizes)).toBeLessThanOrEqual(500)
    // One INSERT per bounded batch preserves yielding without preparing
    // additional statements for smaller chunks of the same transaction.
    expect(insertCalls).toBe(3)
  })

  it('keeps a record written in two halves and indexes it once complete', async () => {
    const line = userText('s2', 'hello')
    const half = Math.floor(line.length / 2)
    const p = transcript('s2', userText('s2', 'first') + line.slice(0, half))
    await sweeper.sweepOneByPath(p)
    expect(await rows('s2')).toBe(1)
    appendFileSync(p, line.slice(half))
    await sweeper.sweepOneByPath(p)
    expect(await rows('s2')).toBe(2)
  })

  it('reads multi-byte text across read-chunk boundaries intact', async () => {
    let body = ''
    for (let i = 0; i < 3000; i++) body += userText('s3', `привет 😀 ${'é'.repeat(1500)} ${i}`)
    const p = transcript('s3', body)
    let result = await sweeper.sweepOneByPath(p)
    expect(result.pending).toBe(true)
    const db = await lc.getDb()
    const cursor = (
      await db.runAndReadAll('SELECT last_offset FROM jsonl_offsets WHERE file_path = ?', [p])
    ).getRowObjects()[0]!
    expect(Number(cursor.last_offset)).toBeGreaterThanOrEqual(sweeper.SWEEP_SLICE_BYTES)
    expect(Number(cursor.last_offset)).toBeLessThan(sweeper.SWEEP_SLICE_BYTES + 4096)
    while (result.pending) result = await sweeper.sweepOneByPath(p)
    expect(await rows('s3')).toBe(3000)
  })

  it('invalidates an unchanged-file cursor after a same-size rewrite', async () => {
    const a = userText('rewrite', 'before')
    const b = a.replace('before', 'after!').replace('u-rewrite-', 'v-rewrite-')
    expect(Buffer.byteLength(a)).toBe(Buffer.byteLength(b))
    const p = transcript('rewrite', a)
    await sweeper.sweepOneByPath(p)
    expect((await sweeper.sweepOneByPath(p)).inserted).toBe(0)
    const mtime = statSync(p).mtimeMs
    writeFileSync(p, b)
    utimesSync(p, new Date(), new Date(mtime + 2000))
    expect((await sweeper.sweepOneByPath(p)).inserted).toBe(1)
    expect(await rows('rewrite')).toBe(1)
  })

  it('does not re-update rows whose attribution is still unknown (F10)', async () => {
    const p = transcript('s4', userText('s4', 'one') + userText('s4', 'two'))
    await sweeper.sweepOneByPath(p)
    const db = await lc.getDb()
    const { SQL_APPLY_TOKEN_AND_SUBAGENT } = await import('./sweep-attribution')
    const apply = (token: string | null, user: string | null) =>
      db.run(SQL_APPLY_TOKEN_AND_SUBAGENT, [token, user, 0, null, 's4'])
    // Unknown token/user (NULL or empty): nothing to change, nothing selected.
    expect((await apply(null, null)).rowsChanged).toBe(0)
    expect((await apply('', '')).rowsChanged).toBe(0)
    // A real attribution fills the rows once…
    expect((await apply('tok-1', 'alice')).rowsChanged).toBe(2)
    // …and repeating it is a no-op.
    expect((await apply('tok-1', 'alice')).rowsChanged).toBe(0)
  })
})
