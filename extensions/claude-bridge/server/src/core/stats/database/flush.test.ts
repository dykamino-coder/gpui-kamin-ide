import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

// Real DuckDB in its own folder.
let dir: string
let lc: typeof import('./lifecycle')
let flushStats: typeof import('./flush').flushStats

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stats-flush-'))
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  vi.resetModules()
  lc = await import('./lifecycle')
  ;({ flushStats } = await import('./flush'))
  await lc.initStatsDb()
})
afterAll(async () => {
  await lc.closeDb()
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

const log = () => fs.statSync(`${lc.getDuckDbPath()}.wal`, { throwIfNoEntry: false })?.size ?? 0
const write = async (rows: number) =>
  (await lc.getDb()).run(
    `INSERT INTO jsonl_events (uuid, session_id, timestamp, type)
     SELECT uuid()::TEXT, 'chat', '2026-12-24', repeat('x', 40) FROM range(${rows})`,
  )
const held = async () => {
  const rows = await (
    await lc.getDb()
  ).runAndReadAll(
    `SELECT SUM(memory_usage_bytes)::DOUBLE FROM duckdb_memory() WHERE tag IN ('IN_MEMORY_TABLE', 'ART_INDEX')`,
  )
  return Number(rows.getRows()[0]![0])
}

it('moves written rows out of memory once writing pauses', async () => {
  await write(500)
  const before = await held()
  await flushStats()
  expect(log()).toBeGreaterThan(0) // the log has just grown: writing may go on
  await flushStats()
  expect(log()).toBe(0)
  expect(await held()).toBeLessThan(before / 4)
})

it('does not wait for a pause when much is written', async () => {
  while (log() <= 4 * 1024 * 1024) await write(2000)
  await flushStats()
  expect(log()).toBe(0)
})

it('waits for an open write transaction and reports nothing lost', async () => {
  const { withStatsWrite } = await import('./write-lock')
  await write(1)
  await flushStats()
  let committed = false
  const writer = withStatsWrite(async () => {
    const db = await lc.getDb()
    await db.run('BEGIN')
    await db.run(`INSERT INTO settings VALUES ('flush', 'kept')`)
    await new Promise((resolve) => setTimeout(resolve, 50))
    await db.run('COMMIT')
    committed = true
  })
  await flushStats()
  expect(committed).toBe(true)
  await writer
  const rows = await (await lc.getDb()).runAndReadAll(`SELECT value FROM settings WHERE key = 'flush'`)
  expect(rows.getRows()).toEqual([['kept']])
})
