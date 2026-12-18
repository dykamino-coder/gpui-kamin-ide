import { testDirectorySync } from '../../../test-support/test-directory.mts'
import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, expect, it, vi } from 'vitest'
import { antigravityDatabase, antigravityImports } from './antigravity-journal'
import { AntigravityTranscript } from './antigravity-transcript'

const id = '11111111-1111-1111-1111-111111111111'
const home = testDirectorySync(path.join(os.tmpdir(), 'agy-read-'))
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
