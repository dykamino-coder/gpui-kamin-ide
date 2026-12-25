import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computeProjectSlug } from './native-paths'

const holder = vi.hoisted(() => ({ dataDir: '' }))
vi.mock('../stats/database/lifecycle', () => ({ getDataDir: () => holder.dataDir }))
vi.mock('../conversation/media', () => ({ nativeMedia: async (items: readonly LogItem[]) => items }))

import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { wire } from '../../../test-support/native-format-map/protobuf'
import { buildHandoff } from '../engine/handoff'
import { resetDigestsForTests } from '../engine/transcript-digest'
import { readHeldNotices } from '../pty/claude-held-notices'
import { claudeContinuation } from '../pty/claude-journal'
import { codexItems } from '../pty/codex-continuation'
import { antigravityContinuation } from '../pty/antigravity-journal'
import { antigravityDatabase } from '../pty/antigravity-database'
import { prepareDelivery } from './prepare-delivery'
import { commitSwitch } from './switch-commit'
import { deliverSwitchTail } from './switch-tail'
import { planSwitch } from './switch-plan'
import { unifiedLogPath } from './conversation-ref'
import type { SwitchDriver } from './switch-types'
import { resetManifestCacheForTests } from './manifest'
import { buildSwitchEntry } from './switch-record'
import { UnifiedLog } from './unified-log'
import { readLogEntries, type LogItem } from './log-read'

let tmp = ''
let envBefore: { HOME?: string; USERPROFILE?: string } = {}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-switch-comp-'))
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

describe('consecutive switches and compaction preservation', () => {
  it('delivers consecutive switches without intervening turns across Claude -> Antigravity -> ChatGPT -> Claude', async () => {
    const sessionsDir = path.join(tmp, 'sessions')
    const claudeDir = path.join(sessionsDir, 'seg-claude')
    const claudeId = '00000000-0000-4000-8000-0000000000aa'
    const slug = path.join(tmp, '.claude', 'projects', computeProjectSlug(claudeDir))
    fs.mkdirSync(slug, { recursive: true })
    fs.writeFileSync(
      path.join(slug, `${claudeId}.jsonl`),
      [
        row('00000000-0000-4000-8000-000000000001', 'user', 'Hello', { sessionId: claudeId }),
        row('00000000-0000-4000-8000-000000000002', 'assistant', 'Hi from Claude', {
          sessionId: claudeId,
          model: 'claude-opus-4-6',
        }),
      ]
        .map((e) => JSON.stringify(e))
        .join('\n') + '\n',
    )

    const p1 = (await planSwitch({
      manifest: null,
      sessionsDir,
      from: { engine: 'claude', nativeId: claudeId, settingsDir: claudeDir, model: 'claude-opus-4-6' },
      target: { engine: 'antigravity', model: 'gemini-4-neon-high' },
      driver: { continuation: antigravityContinuation },
    }))!
    const m1 = commitSwitch(p1)
    expect(readAgyStepTexts(p1.segment.nativeId!).at(-1)).toContain(
      'Model switched from Claude (claude-opus-4-6) to Antigravity (gemini-4-neon-high)',
    )

    const injected: LogItem[] = []
    const codexMock: SwitchDriver = {
      continuation: {
        sync: async (_t, items) => (injected.push(...items), { kind: 'delivered' }),
        seed: async (_t, items) => (injected.push(...items), { kind: 'seeded', nativeId: 'codex-thread-1' }),
      },
    }
    const p2 = (await planSwitch({
      manifest: m1,
      sessionsDir,
      from: {
        engine: 'antigravity',
        nativeId: p1.segment.nativeId,
        settingsDir: p1.segment.settingsDir,
        model: 'gemini-4-neon-high',
      },
      target: { engine: 'codex', model: 'gpt-5.4' },
      driver: codexMock,
    }))!
    const m2 = commitSwitch(p2)
    const codexNotices = codexItems(injected).map((i) =>
      i.type === 'message' ? i.content.map((p) => ('text' in p ? p.text : '')).join('') : '',
    )
    expect(
      codexNotices.some((t) => t.includes('from Claude (claude-opus-4-6) to Antigravity (gemini-4-neon-high)')),
    ).toBe(true)
    expect(codexNotices.some((t) => t.includes('from Antigravity (gemini-4-neon-high) to ChatGPT (gpt-5.4)'))).toBe(
      true,
    )

    const p3 = (await planSwitch({
      manifest: m2,
      sessionsDir,
      from: { engine: 'codex', nativeId: 'codex-thread-1', settingsDir: p2.segment.settingsDir, model: 'gpt-5.4' },
      target: { engine: 'claude', model: 'claude-sonnet-4-6' },
      driver: { continuation: claudeContinuation },
    }))!
    commitSwitch(p3)
    p3.existing = true
    await deliverSwitchTail(p3, claudeContinuation, p3.segment.nativeId, true, true)
    // No turn follows these switches in Claude's own transcript: all go with the next message.
    const claudeFile = path.join(slug, `${claudeId}.jsonl`)
    expect(readLogEntries(claudeFile).some((i) => claudeTextOf(i.entry).includes('Model switched'))).toBe(false)
    expect(readHeldNotices(claudeFile).map((n) => n.content)).toEqual([
      expect.stringContaining('from Claude (claude-opus-4-6) to Antigravity (gemini-4-neon-high)'),
      expect.stringContaining('from Antigravity (gemini-4-neon-high) to ChatGPT (gpt-5.4)'),
      expect.stringContaining('from ChatGPT (gpt-5.4) to Claude (claude-sonnet-4-6)'),
    ])
    expect(
      readLogEntries(unifiedLogPath(p3.ref)).filter(
        (i) => (i.entry as { subtype?: string }).subtype === 'engine_switch',
      ),
    ).toHaveLength(3)
  })

  it('preserves past switches across compaction boundaries and budget truncation', () => {
    const sw1 = buildSwitchEntry({
      from: { engine: 'claude', model: 'claude-opus-4-6' },
      to: { engine: 'antigravity', model: 'gemini-4-neon-high', label: 'gemini-4-neon-high' },
      sessionId: 'c-comp',
      timestamp: ts(2),
    })
    const sw2 = buildSwitchEntry({
      from: { engine: 'antigravity', model: 'gemini-4-neon-high' },
      to: { engine: 'codex', model: 'gpt-5.4', label: 'gpt-5.4' },
      sessionId: 'c-comp',
      timestamp: ts(6),
    })
    const entries: JsonlEntry[] = [
      row('u1', 'user', 'A'.repeat(2500), { timestamp: ts(1) }),
      row('a1', 'assistant', 'B'.repeat(2500), { timestamp: ts(1), model: 'claude-opus-4-6' }),
      sw1,
      {
        type: 'system',
        subtype: 'compact_boundary',
        uuid: 'cb1',
        timestamp: ts(3),
        content: 'Compacted',
      } as JsonlEntry,
      {
        type: 'user',
        uuid: 'cs1',
        isMeta: true,
        isCompactSummary: true,
        timestamp: ts(3),
        message: { role: 'user', content: 'Summary' },
      } as JsonlEntry,
      row('u2', 'user', 'C'.repeat(2500), { timestamp: ts(4), engine: 'antigravity' }),
      row('a2', 'assistant', 'D'.repeat(2500), {
        timestamp: ts(5),
        engine: 'antigravity',
        model: 'gemini-4-neon-high',
      }),
      sw2,
      row('u3', 'user', 'Latest prompt', { timestamp: ts(7), engine: 'codex' }),
    ]
    const items: LogItem[] = entries.map((entry, idx) => ({ entry, offset: idx * 100, end: (idx + 1) * 100 }))
    const src = { conversationId: 'c-comp', engine: 'codex' as const, model: 'gpt-5.4', target: 'claude' as const }
    const nativeDelivery = prepareDelivery(null, items, src, undefined)
    expect(nativeDelivery.items.map((i) => i.entry.uuid)).toEqual(expect.arrayContaining([sw1.uuid, sw2.uuid]))

    const bounded = prepareDelivery(null, nativeDelivery.items, src, {
      tokens: 200,
      capacity: 200,
      estimate: (c) => Math.ceil(JSON.stringify(c ?? '').length / 4),
    })
    expect(bounded.earlier).toContain('Earlier switches:')
    expect(bounded.earlier).toContain('Claude (claude-opus-4-6) → Antigravity (gemini-4-neon-high)')

    const shortened = buildHandoff(entries, src, { budgetBytes: 4000 })!
    expect(shortened.shortened).toBe(true)
    expect(shortened.text).toContain('Earlier engine/model switches:')
    expect(shortened.text).toContain('Claude (claude-opus-4-6) → Antigravity (gemini-4-neon-high)')
  })
})
