import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const holder = vi.hoisted(() => ({ dataDir: '' }))
vi.mock('../stats/database/lifecycle', () => ({ getDataDir: () => holder.dataDir }))
vi.mock('../conversation/media', () => ({ nativeMedia: async (items: readonly LogItem[]) => items }))

import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { wire } from '../../../test-support/native-format-map/protobuf'
import { handoffFromLog } from '../engine/digest-handoff'
import { digestOf, resetDigestsForTests } from '../engine/transcript-digest'
import { claudeRecords } from '../pty/claude-journal'
import { codexItems } from '../pty/codex-continuation'
import { antigravityContinuation } from '../pty/antigravity-journal'
import { antigravityDatabase } from '../pty/antigravity-database'
import { resetManifestCacheForTests } from './manifest'
import { UnifiedLog } from './unified-log'
import { readLogEntries, type LogItem } from './log-read'

let tmp = ''
let envBefore: { HOME?: string; USERPROFILE?: string } = {}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-switch-hist-'))
  holder.dataDir = path.join(tmp, 'data')
  envBefore = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = tmp
  process.env.USERPROFILE = tmp
  vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', tmp)
})

afterEach(() => {
  vi.unstubAllEnvs()
  resetDigestsForTests()
  resetManifestCacheForTests()
  UnifiedLog.resetForTests()
  for (const k of ['HOME', 'USERPROFILE'] as const) {
    if (envBefore[k] === undefined) delete process.env[k]
    else process.env[k] = envBefore[k]
  }
  fs.rmSync(tmp, { recursive: true, force: true })
})

const ts = (m: number) => `2026-12-05T10:${String(m).padStart(2, '0')}:00.000Z`

function row(uuid: string, role: 'user' | 'assistant', text: string, extra: Record<string, unknown> = {}): JsonlEntry {
  const { model, ...rest } = extra
  return {
    type: role,
    uuid,
    parentUuid: null,
    timestamp: ts(1),
    message: { role, content: text, ...(model ? { model } : {}) },
    ...rest,
  } as JsonlEntry
}

function readAgyStepTexts(nativeId: string): string[] {
  const db = new Database(antigravityDatabase(nativeId)!, { readonly: true })
  try {
    const rows = db.prepare('SELECT step_type, step_payload FROM steps ORDER BY idx').all() as Array<{
      step_type: number
      step_payload: Buffer
    }>
    return rows.map((r) => {
      const body = wire(r.step_payload).find((f) => f.number === (r.step_type === 14 ? 19 : 20))?.value as
        Buffer | undefined
      const text = body ? wire(body).find((f) => f.number === (r.step_type === 14 ? 2 : 1))?.value : undefined
      return Buffer.isBuffer(text) ? text.toString('utf8') : ''
    })
  } finally {
    db.close()
  }
}

function claudeTextOf(entry: JsonlEntry): string {
  const c = entry.message?.content
  return typeof c === 'string' ? c : (c?.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n') ?? '')
}

describe('synthetic switch records and authorship across all engines', () => {
  it('preserves full switch chain and assistant authorship across Claude -> Antigravity -> ChatGPT -> Claude', async () => {
    const logFile = path.join(tmp, 'conv.jsonl')
    const log = UnifiedLog.of(logFile)
    log.append([
      row('u1', 'user', 'Question 1', { timestamp: ts(1) }),
      row('a1', 'assistant', 'Claude answer 1', { timestamp: ts(2), model: 'claude-opus-4-6' }),
    ])
    log.appendSwitchMarker(
      {
        fromEngine: 'claude',
        fromModel: 'claude-opus-4-6',
        engine: 'antigravity',
        model: 'gemini-4-neon-high',
        label: 'gemini-4-neon-high',
        timestamp: ts(3),
      },
      'conv-1',
    )
    log.append([
      row('u2', 'user', 'Question 2', { timestamp: ts(4), engine: 'antigravity' }),
      row('a2', 'assistant', 'Gemini answer 2', {
        timestamp: ts(5),
        engine: 'antigravity',
        model: 'gemini-4-neon-high',
      }),
    ])
    log.appendSwitchMarker(
      {
        fromEngine: 'antigravity',
        fromModel: 'gemini-4-neon-high',
        engine: 'codex',
        model: 'gpt-5.4',
        label: 'gpt-5.4',
        timestamp: ts(6),
      },
      'conv-1',
    )
    log.append([
      row('u3', 'user', 'Question 3', { timestamp: ts(7), engine: 'codex' }),
      row('a3', 'assistant', 'Codex answer 3', { timestamp: ts(8), engine: 'codex', model: 'gpt-5.4' }),
    ])
    log.appendSwitchMarker(
      {
        fromEngine: 'codex',
        fromModel: 'gpt-5.4',
        engine: 'claude',
        model: 'claude-sonnet-4-6',
        label: 'claude-sonnet-4-6',
        timestamp: ts(9),
      },
      'conv-1',
    )

    const items = readLogEntries(logFile)
    const claudeTexts = claudeRecords(items, {
      sessionId: '00000000-0000-4000-8000-000000000010',
      cwd: tmp,
      model: 'claude-sonnet-4-6',
      parent: null,
    }).map(claudeTextOf)
    expect(claudeTexts).toEqual([
      'Question 1',
      'Claude answer 1',
      expect.stringContaining(
        'Model switched from Claude (claude-opus-4-6) to Antigravity (gemini-4-neon-high) at 2026-12-05T10:03:00.000Z',
      ),
      'Question 2',
      'Gemini answer 2',
      expect.stringContaining(
        'Model switched from Antigravity (gemini-4-neon-high) to ChatGPT (gpt-5.4) at 2026-12-05T10:06:00.000Z',
      ),
      'Question 3',
      'Codex answer 3',
      expect.stringContaining(
        'Model switched from ChatGPT (gpt-5.4) to Claude (claude-sonnet-4-6) at 2026-12-05T10:09:00.000Z',
      ),
    ])

    const codexTexts = codexItems(items, undefined, true).map((it) =>
      it.type === 'message' ? it.content.map((p) => ('text' in p ? p.text : '')).join('\n') : '',
    )
    expect(codexTexts).toEqual(claudeTexts)

    const seeded = await antigravityContinuation.seed!(
      { engine: 'antigravity', model: 'gemini-4-neon-high', settingsDir: tmp },
      items,
      { conversationId: 'conv-1', log: logFile },
    )
    if (seeded.kind !== 'seeded') throw new Error('expected seeded')
    expect(readAgyStepTexts(seeded.nativeId)).toEqual(claudeTexts)

    const handoff = (await handoffFromLog(logFile, {
      conversationId: 'conv-1',
      engine: 'codex',
      model: 'gpt-5.4',
      target: 'claude',
    }))!
    expect(handoff.text).not.toContain('Treat it as your own earlier turns')
    expect(handoff.text).not.toContain('Treat the history below as your own earlier')
    expect(handoff.text).toContain('Assistant [Claude (claude-opus-4-6)]: Claude answer 1')
    expect(handoff.text).toContain('Assistant [Antigravity (gemini-4-neon-high)]: Gemini answer 2')
    expect(handoff.text).toContain('Assistant [ChatGPT (gpt-5.4)]: Codex answer 3')
    expect(handoff.text).toContain('from Claude (claude-opus-4-6) to Antigravity (gemini-4-neon-high)')
    expect(handoff.text).toContain('from Antigravity (gemini-4-neon-high) to ChatGPT (gpt-5.4)')
    expect(handoff.text).toContain('from ChatGPT (gpt-5.4) to Claude (claude-sonnet-4-6)')

    const digest = await digestOf(logFile)
    expect(digest!.segments).toMatchObject([
      { fromEngine: 'claude', fromModel: 'claude-opus-4-6', engine: 'antigravity', model: 'gemini-4-neon-high' },
      { fromEngine: 'antigravity', fromModel: 'gemini-4-neon-high', engine: 'codex', model: 'gpt-5.4' },
      { fromEngine: 'codex', fromModel: 'gpt-5.4', engine: 'claude', model: 'claude-sonnet-4-6' },
    ])
  })
})
