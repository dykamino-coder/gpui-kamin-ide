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
import { claudeRecords } from './claude-journal'
import { codexItems } from './codex-continuation'

let home = ''
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-native-'))
  vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', home)
})

const engines = ['claude', 'codex', 'antigravity'] as const
const directions = engines.flatMap((source) =>
  engines.filter((target) => target !== source).map((target) => ({ source, target })),
)

it.each(directions)('delivers both roles in native readable fields: $source -> $target', async ({ source, target }) => {
  for (const variant of ['plain', 'attachment-marker', 'image-attachment', 'after-compaction'] as const) {
    const user = `  USER ${source} ${variant} [attachment: example.png]\n literal  `
    const assistant = `  ASSISTANT ${source} ${variant}\n literal  `
    const foreign: LogItem[] = [
      ...items(user, `${variant}-user`),
      ...items(assistant, `${variant}-assistant`).map((item) => ({
        ...item,
        entry: {
          ...item.entry,
          type: 'assistant' as const,
          message: { role: 'assistant' as const, content: [{ type: 'text' as const, text: assistant }] },
        },
      })),
    ].map((item) => ({ ...item, entry: { ...item.entry, engine: source } }))
    if (variant === 'attachment-marker') foreign[0]!.entry.message!.content = [{ type: 'text', text: user }]
    if (variant === 'image-attachment') {
      // Real attachments on both roles: an assistant image becomes a separate
      // native carrier in Antigravity and must not displace either text.
      const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } } as never
      foreign[0]!.entry.message!.content = [{ type: 'text', text: user }, image]
      foreign[1]!.entry.message!.content = [{ type: 'text', text: assistant }, image]
    }
    if (variant === 'after-compaction') {
      foreign.unshift({
        ...foreign[0]!,
        entry: {
          ...foreign[0]!.entry,
          uuid: 'summary',
          isMeta: true,
          isCompactSummary: true,
          message: { role: 'user', content: 'Native compacted context' },
        },
      })
    }
    let delivered: Array<{ role: string; text: string }>
    if (target === 'claude') {
      delivered = claudeRecords(foreign, { sessionId: 'test', cwd: home, model: 'test', parent: null })
        .filter((entry) => entry.message)
        .map((entry) => {
          const content = entry.message!.content ?? ''
          // Text blocks only: an image block is a separate part, not text.
          const text =
            typeof content === 'string'
              ? content
              : content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n')
          return { role: entry.message!.role!, text }
        })
    } else if (target === 'codex') {
      delivered = codexItems(foreign).flatMap((item) =>
        item.type === 'message'
          ? [{ role: item.role, text: item.content.flatMap((part) => ('text' in part ? [part.text] : [])).join('\n') }]
          : [],
      )
    } else {
      const seeded = await antigravityDriver.continuation!.seed!(
        { engine: target, settingsDir: home, model: null },
        foreign,
        { conversationId: variant, log: '' },
      )
      if (seeded.kind !== 'seeded') throw new Error('not seeded')
      const db = new Database(antigravityDatabase(seeded.nativeId)!)
      try {
        delivered = (
          db.prepare('SELECT step_type,step_payload FROM steps ORDER BY idx').all() as Array<{
            step_type: number
            step_payload: Buffer
          }>
        ).map((row) => {
          const isUser = row.step_type === 14
          const body = fields(fields(row.step_payload).get(isUser ? 19 : 20)![0]!)
          // Current CLI: CortexStepUserInput.user_response=2, NOT deprecated query=1.
          return { role: isUser ? 'user' : 'assistant', text: body.get(isUser ? 2 : 1)?.[0]?.toString() ?? '' }
        })
      } finally {
        db.close()
      }
    }
    expect(delivered.filter((turn) => turn.text === user)).toEqual([{ role: 'user', text: user }])
    expect(delivered.filter((turn) => turn.text === assistant)).toEqual([{ role: 'assistant', text: assistant }])
  }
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

it('repairs deprecated text fields in existing imports once, retaining media, receipts and native steps', async () => {
  const foreign = items('previously imported user text')
  foreign[0]!.entry.message!.content = [
    { type: 'text', text: 'previously imported user text' },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } } as never,
  ]
  foreign.push(...items('rewound step', 'rewound'))
  const target = { engine: 'antigravity' as const, settingsDir: home, model: null }
  const context = { conversationId: 'existing', log: '' }
  const seeded = await antigravityDriver.continuation!.seed!(target, foreign, context)
  if (seeded.kind !== 'seeded') throw new Error('not seeded')
  const db = new Database(antigravityDatabase(seeded.nativeId)!)
  try {
    // Reproduce the old writer exactly: only the USER_INPUT string tag differs.
    const originals = db.prepare('SELECT idx,step_payload FROM steps ORDER BY idx').all() as Array<{
      idx: number
      step_payload: Buffer
    }>
    for (const row of originals) {
      const payload = Buffer.from(row.step_payload)
      const body = fields(payload).get(19)![0]!
      expect(body[0]).toBe(18)
      payload[payload.indexOf(body)] = 10 // deprecated query=1 instead of user_response=2
      db.prepare('UPDATE steps SET step_payload=? WHERE idx=?').run(payload, row.idx)
    }
    const legacy = (db.prepare('SELECT step_payload FROM steps WHERE idx=0').get() as { step_payload: Buffer })
      .step_payload
    db.prepare('INSERT INTO steps (idx,step_type,metadata,step_payload) VALUES (100,14,?,?)').run(
      Buffer.from('native'),
      legacy,
    )
    db.prepare('UPDATE steps SET metadata=? WHERE idx=1').run(Buffer.from('rewound'))
    db.exec('DELETE FROM bridge_import_migrations')
    const before = db.prepare('SELECT idx,metadata,step_payload FROM steps ORDER BY idx').all() as Array<{
      idx: number
      metadata: Buffer
      step_payload: Buffer
    }>
    await antigravityDriver.continuation!.sync!({ ...target, nativeId: seeded.nativeId }, [], context)
    await antigravityDriver.continuation!.sync!({ ...target, nativeId: seeded.nativeId }, [], context)
    const after = db.prepare('SELECT idx,metadata,step_payload FROM steps ORDER BY idx').all() as typeof before
    expect(after).toHaveLength(3)
    expect(after[0]!.metadata).toEqual(before[0]!.metadata)
    const repaired = fields(fields(after[0]!.step_payload).get(19)![0]!)
    expect(repaired.get(2)![0]!.toString()).toBe('previously imported user text')
    expect(repaired.has(1)).toBe(false)
    expect(repaired.get(9)).toEqual(fields(fields(before[0]!.step_payload).get(19)![0]!).get(9))
    expect(after.slice(1)).toEqual(before.slice(1))
    expect(importedAntigravityStep(seeded.nativeId, 0)).toBe(true)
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
      expect(rows.at(-1)!.p.includes(Buffer.from('hello'))).toBe(true)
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

// Native agy 1.5.24 descriptors: Media.mime_type=1, inline_data=2;
// CortexStepUserInput.media=9; CortexStepMcpTool.media=6. images=5 is deprecated.
function fields(buffer: Buffer): Map<number, Buffer[]> {
  let offset = 0
  const result = new Map<number, Buffer[]>()
  const integer = () => {
    let n = 0,
      shift = 0,
      b: number
    do {
      b = buffer[offset++]!
      n += (b & 127) * 2 ** shift
      shift += 7
    } while (b & 128)
    return n
  }
  while (offset < buffer.length) {
    const tag = integer()
    if (tag % 8 === 0) {
      integer()
      continue
    }
    if (tag % 8 !== 2) throw new Error(`Unexpected wire type ${tag % 8}`)
    const length = integer()
    const value = buffer.subarray(offset, offset + length)
    offset += length
    const key = Math.floor(tag / 8)
    result.set(key, [...(result.get(key) ?? []), value])
  }
  return result
}

it.each(['claude', 'codex'] as const)(
  'uses the current native media carrier for every %s attachment envelope',
  async (engine) => {
    const original = Buffer.from('89504e470d0a1a0a' + 'ff'.repeat(400 * 1024), 'hex')
    for (const envelope of ['user', 'assistant', 'tool_result'] as const) {
      for (const encoding of ['base64', 'url'] as const) {
        const image = {
          type: 'image',
          source:
            encoding === 'base64'
              ? { type: 'base64', media_type: 'image/png', data: original.toString('base64') }
              : { type: 'url', url: `data:image/png;base64,${original.toString('base64')}` },
        }
        const foreign = items('look')
        if (envelope === 'tool_result')
          foreign.push({
            ...foreign[0]!,
            entry: {
              ...foreign[0]!.entry,
              uuid: 'call',
              engine,
              type: 'assistant',
              message: {
                role: 'assistant',
                content: [
                  { type: 'tool_use', id: 'read', name: 'mcp__bridge__Read', input: { file_path: '/image.png' } },
                ],
              },
            },
          } as LogItem)
        const role = envelope === 'assistant' ? 'assistant' : 'user'
        foreign.push({
          ...foreign[0]!,
          entry: {
            ...foreign[0]!.entry,
            uuid: 'picture',
            engine,
            type: role,
            message: {
              role,
              content:
                envelope === 'tool_result' ? [{ type: 'tool_result', tool_use_id: 'read', content: [image] }] : [image],
            },
          },
        } as LogItem)
        const seeded = await antigravityDriver.continuation!.seed!(
          { engine: 'antigravity', settingsDir: home, model: null },
          foreign,
          { conversationId: 'c', log: '' },
        )
        if (seeded.kind !== 'seeded') throw new Error('not seeded')
        const db = new Database(antigravityDatabase(seeded.nativeId)!)
        try {
          const rows = db.prepare('SELECT step_payload AS p FROM steps ORDER BY idx').all() as { p: Buffer }[]
          const body = fields(fields(rows.at(-1)!.p).get(envelope === 'tool_result' ? 47 : 19)![0]!)
          expect(body.has(5)).toBe(false)
          const media = fields(body.get(envelope === 'tool_result' ? 6 : 9)![0]!)
          expect(media.get(1)![0]!.toString()).toBe('image/png')
          expect(media.get(2)![0]).toEqual(original)
          if (envelope === 'tool_result') expect(fields(body.get(2)![0]!).get(1)![0]!.toString()).toBe('read')
        } finally {
          db.close()
        }
      }
    }
  },
)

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
