import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { antigravityDatabase } from './antigravity-database'
import { antigravityContinuation, antigravityImports, rollbackAntigravityImport } from './antigravity-journal'
import { repairAntigravityJournal, MIGRATION } from './antigravity-journal-repair'
import { hasAntigravityConversation } from './antigravity-saved-conversation'
import { AntigravityConversation } from './antigravity-conversation'
import { AntigravityHookEvents } from './antigravity-hook-events'
import { AntigravityTranscript } from './antigravity-transcript'
import { syncNative } from '../conversation/continuation'
import type { LogItem } from '../conversation/log-read'

let home: string
let id: string
let db: Database.Database
const item = (uuid: string) =>
  ({
    offset: 0,
    end: 20,
    entry: {
      type: 'user',
      uuid,
      timestamp: '2026-12-01T12:00:00Z',
      engine: 'codex',
      message: { role: 'user', content: 'previous message' },
    },
  }) as LogItem
const context = { conversationId: 'test', log: '' }
const target = () => ({ engine: 'antigravity' as const, settingsDir: home, model: null, nativeId: id })

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-busy-'))
  vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', home)
  const seeded = await antigravityContinuation.seed!(target(), [item('first')], context)
  if (seeded.kind !== 'seeded') throw new Error('seed failed')
  id = seeded.nativeId
  const file = antigravityDatabase(id)!
  expect(file.startsWith(home)).toBe(true)
  db = new Database(file)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
})
afterEach(() => {
  vi.useRealTimers()
  db?.close()
  vi.unstubAllEnvs()
  fs.rmSync(home, { recursive: true, force: true })
})

it.each(['sync', 'rollback', 'repair', 'resume'])(
  'retries a busy %s with the writer released by a later turn',
  async (op) => {
    const key = (db.prepare('SELECT key FROM bridge_imports').get() as { key: string }).key
    if (op === 'repair') db.exec('DELETE FROM bridge_import_migrations')
    db.exec('BEGIN EXCLUSIVE')
    const run = async () => {
      if (op === 'sync') return antigravityContinuation.sync!(target(), [item('next')], context)
      if (op === 'rollback') return rollbackAntigravityImport(id, key)
      if (op === 'repair') return repairAntigravityJournal(id)
      return hasAntigravityConversation(home, id)
    }
    const result = run().catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(op === 'rollback' ? 5500 : 300)
    db.exec('ROLLBACK')
    await vi.advanceTimersByTimeAsync(1500)
    const outcome = await result
    expect(outcome).not.toBeInstanceOf(Error)
    if (op === 'resume') expect(outcome).toBe(true)
    if (op === 'repair')
      expect(db.prepare('SELECT name FROM bridge_import_migrations').get()).toEqual({ name: MIGRATION })
    expect(db.prepare('SELECT idx FROM steps').all()).toHaveLength(op === 'sync' ? 2 : op === 'rollback' ? 0 : 1)
  },
)

it('lets another chat resume while a locked one is still waiting for a retry', async () => {
  const other = await antigravityContinuation.seed!(target(), [item('other')], context)
  if (other.kind !== 'seeded') throw new Error('second seed failed')
  db.exec('BEGIN EXCLUSIVE')
  const done = vi.fn()
  const start = performance.now()
  const waiting = hasAntigravityConversation(home, id).then(done)
  const elapsed = performance.now() - start
  expect(await hasAntigravityConversation(home, other.nativeId)).toBe(true)
  expect(done).not.toHaveBeenCalled()
  db.exec('ROLLBACK')
  await vi.advanceTimersByTimeAsync(1000)
  await waiting
  expect(done).toHaveBeenCalledExactlyOnceWith(true)
  expect(elapsed).toBeLessThan(50)
})

it('reports a persistent lock instead of resuming as an empty chat', async () => {
  db.exec('BEGIN EXCLUSIVE')
  const result = Promise.resolve()
    .then(() => hasAntigravityConversation(home, id))
    .catch((e: unknown) => e)
  await vi.advanceTimersByTimeAsync(6000)
  expect(await result).toMatchObject({ message: expect.stringMatching(/busy.*retry/i) })
})

it('projects the last answer once even when the store is locked at Stop', async () => {
  const input = path.join(home, 'transcript.jsonl')
  const output = path.join(home, 'out.jsonl')
  fs.writeFileSync(
    input,
    JSON.stringify({
      step_index: 1,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      content: 'LAST ANSWER',
    }) + '\n',
  )
  const transcript = new AntigravityTranscript(input, output, id, () => {}, [], antigravityImports(id))
  const chat = {
    launch: { config: {} },
    appDir: home,
    session: { id: 's' },
    conversation: { nativeId: id, transcript },
    inTurn: true,
    diagnostic: vi.fn(),
  }
  const conversation = new AntigravityConversation(chat as never, {} as never)
  const events = new AntigravityHookEvents(
    chat as never,
    { conversation, lateSteer: { turn: vi.fn() }, usage: { publish: vi.fn() } } as never,
  )
  db.exec('BEGIN EXCLUSIVE')
  try {
    events.handle('Stop', { conversationId: id, fullyIdle: true })
    expect(chat.inTurn).toBe(false)
    expect(fs.readFileSync(output, 'utf8')).toBe('')
    db.exec('ROLLBACK')
    await vi.advanceTimersByTimeAsync(1000)
    expect(fs.readFileSync(output, 'utf8').match(/LAST ANSWER/g)).toHaveLength(1)
    conversation.drain()
    expect(fs.readFileSync(output, 'utf8').match(/LAST ANSWER/g)).toHaveLength(1)
  } finally {
    conversation.close()
  }
})

it('refuses a persistently busy return switch instead of falling back to a hidden block', async () => {
  db.exec('BEGIN EXCLUSIVE')
  const result = syncNative(antigravityContinuation, target(), [item('locked')], context).catch((e: unknown) => e)
  await vi.advanceTimersByTimeAsync(6000)
  expect(await result).toMatchObject({ message: expect.stringMatching(/busy.*retry/i) })
})
