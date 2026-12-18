import { testDirectorySync } from '../../../test-support/test-directory.mts'
import 'reflect-metadata'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import os, { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

// A Claude session that left a multi-engine chat is given the other engines'
// turns as records of its own transcript (pty/claude-journal.ts). Those turns
// were billed where they happened (the conversation's log, their own engine):
// in the Claude transcript they are no Claude API response and no Claude tool
// work.

let dir: string
let lc: typeof import('./database/lifecycle')
let sweep: typeof import('./jsonl-sweeper')
const ts = '2026-11-10T12:00:00.000Z'
const SESSION = 'claude-native'

beforeAll(async () => {
  dir = testDirectorySync(join(tmpdir(), 'bridge-records-accounting-'))
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  vi.spyOn(os, 'homedir').mockReturnValue(dir)
  vi.resetModules()
  lc = await import('./database/lifecycle')
  sweep = await import('./jsonl-sweeper')
  await lc.initStatsDb()
  const db = await lc.getDb()
  await db.run(
    `INSERT INTO session_tokens (session_id, token_id, user_name, created_at, deleted) VALUES (?, ?, ?, ?, 0)`,
    [SESSION, 'alice-token', 'alice', ts],
  )
})

afterAll(async () => {
  await lc.closeDb()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

const base = (uuid: string, sessionId: string) => ({ uuid, parentUuid: null, sessionId, timestamp: ts })

describe('records Bridge wrote into a Claude transcript', () => {
  it('are never counted as Claude usage or Claude tool work', async () => {
    const { claudeRecords } = await import('../pty/claude-journal')
    // ChatGPT's turn with a gateway tool call, as the conversation's log holds it.
    const codex = { sessionId: 'thread-9', engine: 'codex' }
    const items = [
      { ...base('x-u9', 'thread-9'), ...codex, type: 'user', message: { role: 'user', content: 'read it' } },
      {
        ...base('x-call', 'thread-9'),
        ...codex,
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'call_9', name: 'mcp__bridge__Read', input: {} }],
        },
      },
      {
        ...base('x-result', 'thread-9'),
        ...codex,
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_9', content: 'body' }] },
      },
      {
        ...base('x-text', 'thread-9'),
        ...codex,
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] },
      },
    ].map((entry, i) => ({ entry: entry as never, offset: i, end: i + 1 }))
    const records = claudeRecords(items, {
      sessionId: SESSION,
      cwd: '/work',
      model: 'claude-haiku-5-5',
      parent: 'n-a1',
      context: 50_000,
    })
    expect(records.filter((r) => r.type === 'assistant')).toHaveLength(2)

    const own = [
      { ...base('n-u1', SESSION), type: 'user', message: { role: 'user', content: 'hi' } },
      {
        ...base('n-a1', SESSION),
        type: 'assistant',
        message: {
          id: 'msg_01own',
          role: 'assistant',
          model: 'claude-haiku-5-5',
          content: [{ type: 'tool_use', id: 'toolu_own', name: 'Read', input: {} }],
          usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        },
      },
      {
        ...base('n-r1', SESSION),
        parentUuid: 'n-a1',
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_own', content: 'x' }] },
      },
    ]
    const folder = join(dir, '.claude', 'projects', 'slug')
    mkdirSync(folder, { recursive: true })
    const file = join(folder, `${SESSION}.jsonl`)
    writeFileSync(file, [...own, ...records].map((e) => JSON.stringify(e)).join('\n') + '\n')
    await sweep.sweepOneByPath(file)

    const db = await lc.getDb()
    const rows = (
      await db.runAndReadAll(
        `SELECT type, message_id, input_tokens, tool_name FROM jsonl_events WHERE session_id = ? ORDER BY type`,
        [SESSION],
      )
    ).getRowObjects() as Array<Record<string, any>>
    // Claude's own response, call and result only.
    expect(rows.filter((r) => r.type === 'assistant').map((r) => r.message_id)).toEqual(['msg_01own'])
    expect(rows.filter((r) => r.type === 'tool_use').map((r) => r.tool_name)).toEqual(['Read'])
    expect(rows.filter((r) => r.type === 'tool_result')).toHaveLength(1)
  })
})
