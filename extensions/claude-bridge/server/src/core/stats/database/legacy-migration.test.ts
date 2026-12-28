import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { migrateFromSqlite } from './legacy-migration'

const state = vi.hoisted(() => ({ inspect: () => {}, fail: true }))
vi.mock('../../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn() }))
vi.mock('./schema', () => ({ initSchema: vi.fn() }))
vi.mock('@duckdb/node-api', () => ({
  DuckDBInstance: {
    async create(file: string) {
      fs.writeFileSync(file, 'partial')
      return {
        async connect() {
          return {
            async run() {
              state.inspect()
              if (state.fail) throw new Error('interrupted')
            },
            async runAndReadAll() {
              return { getRowObjects: () => [] }
            },
            disconnectSync() {},
          }
        },
        closeSync() {
          fs.writeFileSync(file, 'closed')
        },
      }
    },
  },
}))

it('publishes only a closed complete import and retries after an interruption', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-db-'))
  const legacy = path.join(dir, 'old.db')
  const backup = legacy + '.backup'
  const db = path.join(dir, 'stats.duckdb')
  fs.writeFileSync(legacy, 'legacy')
  try {
    state.inspect = () => expect(fs.existsSync(db)).toBe(false)
    await expect(migrateFromSqlite(legacy, backup, db)).rejects.toThrow('interrupted')
    expect(fs.readFileSync(legacy, 'utf8')).toBe('legacy')
    expect(fs.existsSync(db)).toBe(false)
    state.fail = false
    await migrateFromSqlite(legacy, backup, db)
    expect(fs.readFileSync(db, 'utf8')).toBe('closed')
    expect(fs.readFileSync(backup, 'utf8')).toBe('legacy')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
