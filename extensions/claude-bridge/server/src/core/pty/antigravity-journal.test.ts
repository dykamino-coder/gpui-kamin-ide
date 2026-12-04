import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { antigravityDriver } from './antigravity-launch'
import type { LogItem } from '../conversation/unified-log'
import { antigravityDatabase, hasAntigravitySteps, importedAntigravityStep } from './antigravity-journal'
import { AntigravityTranscript } from './antigravity-transcript'

let home = ''
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-native-'))
  vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', home)
})

it('does not resume a database named at startup before any step was written', () => {
  const id = '11111111-1111-4111-8111-111111111111'
  const file = antigravityDatabase(id)!
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, 'not a database')
  expect(hasAntigravitySteps(id)).toBe(false)
  fs.rmSync(file)
  const db = new Database(file)
  try {
    db.exec('CREATE TABLE steps (idx integer PRIMARY KEY)')
    expect(hasAntigravitySteps(id)).toBe(false)
    db.exec('INSERT INTO steps VALUES (0)')
    expect(hasAntigravitySteps(id)).toBe(true)
  } finally {
    db.close()
  }
})

it.each([false, true])(
  'preserves native Bridge calls, results, images and error status=%s; projections do not duplicate imports',
  async (isError) => {
    const foreign = items('look')
    foreign.push({
      ...foreign[0]!,
      entry: {
        ...foreign[0]!.entry,
        uuid: 'call',
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'tool1', name: 'mcp__bridge__Read', input: { file_path: '/x.png' } }],
        },
      },
    })
    foreign.push({
      ...foreign[0]!,
      entry: {
        ...foreign[0]!.entry,
        uuid: 'result',
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'tool1',
              is_error: isError,
              content: [
                { type: 'text', text: 'FULL_RESULT_' + 'x'.repeat(70_000) },
                { type: 'image', source: { type: 'base64', data: 'aGVsbG8=', media_type: 'image/png' } } as never,
              ],
            },
          ],
        },
      },
    })
    const result = await antigravityDriver.continuation!.seed!(
      { engine: 'antigravity', settingsDir: home, model: null },
      foreign,
      { conversationId: 'c', log: '' },
    )
    if (result.kind !== 'seeded') throw new Error('not seeded')
    const db = new Database(path.join(home, '.gemini', 'antigravity-cli', 'conversations', `${result.nativeId}.db`))
    try {
      // agy 1.5.20 rejects version 0 as "conversation not found" before
      // reading any steps; version 1 resumes these same bytes (live CLI probe).
      expect(db.pragma('user_version', { simple: true })).toBe(1)
      const rows = db.prepare('SELECT step_type,status,step_payload AS p FROM steps ORDER BY idx').all() as {
        step_type: number
        status: number
        p: Buffer
      }[]
      expect(rows.map((r) => r.step_type)).toEqual([14, 15, 38])
      expect(rows.at(-1)!.status).toBe(isError ? 7 : 3)
      expect(rows.at(-1)!.p.includes(Buffer.from([32, isError ? 7 : 3]))).toBe(true)
      expect(rows[1]!.p.includes(Buffer.from('mcp_bridge_Read'))).toBe(true)
      expect(rows.at(-1)!.p.includes(Buffer.from('FULL_RESULT_' + 'x'.repeat(70_000)))).toBe(true)
      expect(rows.at(-1)!.p.includes(Buffer.from('aGVsbG8='))).toBe(true)
      expect(importedAntigravityStep(result.nativeId, 0)).toBe(true)
      const input = path.join(home, 'transcript.jsonl'),
        output = path.join(home, 'projection.jsonl')
      fs.writeFileSync(
        input,
        JSON.stringify({ step_index: 0, type: 'USER_INPUT', status: 'DONE', content: 'look' }) + '\n',
      )
      new AntigravityTranscript(
        input,
        output,
        result.nativeId,
        () => {},
        [],
        (index) => importedAntigravityStep(result.nativeId, index),
      ).drain()
      expect(fs.existsSync(output) ? fs.readFileSync(output, 'utf8') : '').toBe('')
      // A rewind replaces a native row at the same index: it is a new real turn.
      db.prepare('UPDATE steps SET metadata=? WHERE idx=0').run(Buffer.from('changed'))
      expect(importedAntigravityStep(result.nativeId, 0)).toBe(false)
    } finally {
      db.close()
    }
  },
)
afterEach(() => {
  vi.unstubAllEnvs()
  fs.rmSync(home, { recursive: true, force: true })
})

const items = (text: string, uuid = 'foreign-user'): LogItem[] => [
  {
    offset: 0,
    end: 100,
    entry: {
      type: 'user',
      uuid,
      timestamp: '2026-12-01T12:00:00Z',
      engine: 'codex',
      message: { role: 'user', content: text },
    },
  } as LogItem,
]

it('the registered driver seeds and synchronizes its native conversation, without a hidden block', async () => {
  expect(antigravityDriver.continuation?.seed).toBeTypeOf('function')
  const target = { engine: 'antigravity' as const, settingsDir: home, model: null }
  const context = { conversationId: 'logical', log: path.join(home, 'log') }
  const result = await antigravityDriver.continuation!.seed!(target, items('FALCON'), context)
  expect(result.kind).toBe('seeded')
  if (result.kind !== 'seeded') throw new Error('not seeded')
  const native = { ...target, nativeId: result.nativeId }
  const db = new Database(path.join(home, '.gemini', 'antigravity-cli', 'conversations', `${result.nativeId}.db`))
  try {
    expect(db.prepare('SELECT step_type,status,step_format FROM steps').all()).toEqual([
      { step_type: 14, status: 3, step_format: 0 },
    ])
    expect(
      Buffer.from((db.prepare('SELECT step_payload AS p FROM steps').get() as { p: Buffer }).p).includes(
        Buffer.from('FALCON'),
      ),
    ).toBe(true)
    expect(antigravityDriver.hasNativeConversation!(home, result.nativeId)).toBe(true)
    await antigravityDriver.continuation!.sync!(native, items('SECOND', 'second'), context)
    await antigravityDriver.continuation!.sync!(native, items('SECOND', 'second'), context)
    expect((db.prepare('SELECT count(*) AS n FROM steps').get() as { n: number }).n).toBe(2)
  } finally {
    db.close()
  }
})
