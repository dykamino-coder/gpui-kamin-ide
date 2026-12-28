import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, expect, it, vi } from 'vitest'
import { AntigravityImports } from './antigravity-import-reader'
import { antigravityImports } from './antigravity-journal'
import { antigravityDatabase } from './antigravity-database'
import { AntigravityTranscript } from './antigravity-transcript'

const id = '11111111-1111-1111-1111-111111111111'
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-read-'))
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  fs.rmSync(home, { recursive: true, force: true })
})

function setup() {
  vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', home)
  const file = antigravityDatabase(id)!
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const db = new Database(file)
  db.exec(`
    CREATE TABLE steps(idx INTEGER PRIMARY KEY, metadata TEXT);
    CREATE TABLE bridge_imports(idx INTEGER PRIMARY KEY, metadata TEXT);
    WITH RECURSIVE ids(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM ids WHERE i<999)
      INSERT INTO steps SELECT i, 'initial' FROM ids;
    INSERT INTO bridge_imports SELECT * FROM steps;
  `)
  db.close()
  const input = path.join(home, 'input')
  const output = path.join(home, 'output')
  const line = (step_index: number) =>
    JSON.stringify({ step_index, type: 'USER_INPUT', status: 'DONE', content: 'new turn' }) + '\n'
  fs.writeFileSync(input, Array.from({ length: 1000 }, (_, i) => line(i)).join(''))
  const mapper = new AntigravityTranscript(input, output, id, () => {}, [], antigravityImports(id))
  return { mapper, input, output, file, line }
}

it('reads a batch on one connection and rechecks metadata on the next pass', () => {
  const { mapper, input, output, file, line } = setup()
  const close = vi.spyOn(Database.prototype, 'close')
  mapper.drain()
  expect(fs.readFileSync(output, 'utf8')).toBe('')
  expect(close).toHaveBeenCalledTimes(1)
  mapper.drain()
  expect(close).toHaveBeenCalledTimes(1)
  const db = new Database(file)
  db.exec("UPDATE steps SET metadata='replaced' WHERE idx=0")
  db.close()
  fs.appendFileSync(input, line(0))
  mapper.drain()
  expect(fs.readFileSync(output, 'utf8')).toContain('new turn')
})

it('releases the journal when projection fails, including a standalone preview', () => {
  const { mapper, file } = setup()
  const db = new Database(file)
  db.exec('DROP TABLE steps')
  db.close()
  const close = vi.spyOn(Database.prototype, 'close')
  expect(() => mapper.drain()).toThrow(/no such table/)
  expect(close).toHaveBeenCalledTimes(1)
  expect(() => mapper.preview({ step_index: 0, content: 'next', thinking: '' })).toThrow(/no such table/)
  expect(close).toHaveBeenCalledTimes(2)
})

it('yields a locked import lookup before 50 ms and retries the same step', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-lock-'))
  const file = path.join(dir, 'steps.db')
  const db = new Database(file)
  const reader = new AntigravityImports(file)
  try {
    db.exec('CREATE TABLE steps(idx INTEGER PRIMARY KEY, metadata TEXT)')
    db.exec("INSERT INTO steps VALUES(1,'imported')")
    db.exec('CREATE TABLE bridge_imports AS SELECT * FROM steps')
    db.exec('BEGIN EXCLUSIVE')
    const start = performance.now()
    let code
    try {
      reader.has(1)
    } catch (error) {
      code = (error as NodeJS.ErrnoException).code
    } finally {
      reader.close()
    }
    const elapsed = performance.now() - start
    expect(code).toBe('SQLITE_BUSY')
    expect(elapsed).toBeLessThan(50)
    db.exec('ROLLBACK')
    expect(reader.has(1)).toBe(true)
  } finally {
    reader.close()
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}, 15000)

it('does not turn a locked history check into an empty conversation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-history-lock-'))
  const { hasAntigravitySteps, antigravityDatabase } = await import('./antigravity-database')
  const id = '11111111-1111-4111-8111-111111111111'
  vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', dir)
  try {
    const file = antigravityDatabase(id)!
    expect(file.startsWith(dir)).toBe(true)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const db = new Database(file)
    try {
      db.exec('CREATE TABLE steps(idx INTEGER PRIMARY KEY); INSERT INTO steps VALUES(1); BEGIN EXCLUSIVE')
      const start = performance.now()
      let code
      try {
        hasAntigravitySteps(id)
      } catch (error) {
        code = (error as NodeJS.ErrnoException).code
      }
      const elapsed = performance.now() - start
      expect(code).toBe('SQLITE_BUSY')
      expect(elapsed).toBeLessThan(50)
      db.exec('ROLLBACK')
      expect(hasAntigravitySteps(id)).toBe(true)
    } finally {
      db.close()
    }
  } finally {
    vi.unstubAllEnvs()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}, 20000)

it('coalesces busy reads and retries without a new file event', async () => {
  const { AntigravityConversation } = await import('./antigravity-conversation')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-busy-'))
  let busy = true
  const drain = vi.fn(() => {
    if (busy) throw Object.assign(new Error('locked'), { code: 'SQLITE_BUSY' })
  })
  const chat = {
    appDir: dir,
    launch: { config: {} },
    diagnostic: vi.fn(),
    conversation: { nativeId: 'child', transcript: { drain } },
  }
  vi.useFakeTimers()
  const conversation = new AntigravityConversation(chat as never, {} as never)
  try {
    conversation.drain()
    conversation.drain()
    busy = false
    await vi.advanceTimersByTimeAsync(300)
    expect(drain).toHaveBeenCalledTimes(3)
    busy = true
    conversation.drain()
    busy = false
    conversation.close()
    const before = drain.mock.calls.length
    await vi.advanceTimersByTimeAsync(500)
    expect(drain).toHaveBeenCalledTimes(before)
  } finally {
    vi.useRealTimers()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}, 30000)
