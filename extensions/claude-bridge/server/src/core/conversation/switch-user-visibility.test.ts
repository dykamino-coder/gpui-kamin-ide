import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const holder = vi.hoisted(() => ({ dataDir: '' }))
vi.mock('../stats/database/lifecycle', () => ({ getDataDir: () => holder.dataDir }))
vi.mock('../conversation/media', () => ({ nativeMedia: async (items: readonly LogItem[]) => items }))

import { BRIDGE_PROMPT_ID_PREFIX, isBridgeRecord } from '@kamin/bridge-contracts/engine-accounting'
import { recentConsoleMessages } from '../codex/console-history'
import { buildHandoff } from '../engine/handoff'
import { digestOf, resetDigestsForTests } from '../engine/transcript-digest'
import { wire } from '../../../test-support/native-format-map/protobuf'
import { classify } from '../project-sessions/render'
import { antigravityContinuation } from '../pty/antigravity-journal'
import { antigravityDatabase } from '../pty/antigravity-database'
import { readHeldNotices } from '../pty/claude-held-notices'
import { claudeContinuation } from '../pty/claude-journal'
import { codexItems } from '../pty/codex-continuation'
import { isVisibleEntry } from '../pty/segment-index'
import { commitSwitch } from './switch-commit'
import { deliverSwitchTail } from './switch-tail'
import { nativeTranscriptPath, slugDirOf } from './native-paths'
import { planSwitch } from './switch-plan'
import { startSegmentPump } from './running-segment'
import { unifiedLogPath } from './conversation-ref'
import type { SwitchDriver } from './switch-types'
import { resetManifestCacheForTests } from './manifest'
import { portableTurns } from './portable-turns'
import { UnifiedLog } from './unified-log'
import { readLogEntries, type LogItem } from './log-read'

let tmp = ''
const ts = (s: number) => `2026-12-06T13:35:${String(s).padStart(2, '0')}.000Z`

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-user-vis-'))
  holder.dataDir = path.join(tmp, 'data')
  vi.stubEnv('HOME', tmp)
  vi.stubEnv('USERPROFILE', tmp)
  vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', tmp)
})

afterEach(() => {
  vi.unstubAllEnvs()
  resetDigestsForTests()
  resetManifestCacheForTests()
  UnifiedLog.resetForTests()
  fs.rmSync(tmp, { recursive: true, force: true })
})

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

async function seedAntigravityChat(sessionsDir: string): Promise<{ settingsDir: string; nativeId: string }> {
  const settingsDir = path.join(sessionsDir, 'seg-agy')
  const r = (uuid: string, parentUuid: string | null, role: 'user' | 'assistant', s: number, content: unknown) => ({
    type: role,
    engine: 'antigravity',
    uuid,
    parentUuid,
    timestamp: ts(s),
    message: { role, ...(role === 'assistant' ? { model: 'gemini-4-neon-high' } : {}), content },
  })
  const baseRows = [
    r('agy-u1', null, 'user', 1, 'Please read package.json'),
    r('agy-c1', 'agy-u1', 'assistant', 2, [
      { type: 'tool_use', id: 'call_agy_1', name: 'mcp_bridge_Read', input: { file_path: 'package.json' } },
    ]),
    r('agy-r1', 'agy-c1', 'user', 3, [{ type: 'tool_result', tool_use_id: 'call_agy_1', content: '{"name":"demo"}' }]),
    r('agy-a1', 'agy-r1', 'assistant', 4, [{ type: 'text', text: 'Read package.json.' }]),
  ]
  const seeded = await antigravityContinuation.seed!(
    { engine: 'antigravity', model: 'gemini-4-neon-high', settingsDir },
    baseRows.map((entry, i) => ({ entry: entry as never, offset: i * 10, end: (i + 1) * 10 })),
    { conversationId: 'agy-init', log: '' },
  )
  if (seeded.kind !== 'seeded') throw new Error('expected agy seed')
  const nativeId = seeded.nativeId
  const slug = slugDirOf(settingsDir)
  fs.mkdirSync(slug, { recursive: true })
  const rows = baseRows.map((x) => ({ ...x, sessionId: nativeId }))
  fs.writeFileSync(path.join(slug, `${nativeId}.jsonl`), rows.map((x) => JSON.stringify(x)).join('\n') + '\n')
  return { settingsDir, nativeId }
}

async function switchAgyToClaude(sessionsDir: string) {
  const agy = await seedAntigravityChat(sessionsDir)
  const p1 = (await planSwitch({
    manifest: null,
    sessionsDir,
    from: { engine: 'antigravity', nativeId: agy.nativeId, settingsDir: agy.settingsDir, model: 'gemini-4-neon-high' },
    target: { engine: 'claude', model: 'claude-sonnet-4-6' },
    driver: { continuation: claudeContinuation },
  }))!
  const m1 = commitSwitch(p1)
  p1.existing = true
  await deliverSwitchTail(p1, claudeContinuation, p1.segment.nativeId, true, true)
  return { p1, m1 }
}

describe('transferred user prompt visibility across A -> Claude -> A and A -> Claude -> Codex', () => {
  const fromClaude = (p: Awaited<ReturnType<typeof switchAgyToClaude>>['p1']) => ({
    engine: 'claude' as const,
    nativeId: p.segment.nativeId,
    settingsDir: p.segment.settingsDir,
    model: 'claude-sonnet-4-6',
  })

  it('A -> Claude -> A: prompts visible in Claude CLI (no isMeta), single in Bridge chat, preserved on return', async () => {
    const sessionsDir = path.join(tmp, 'sessions')
    const { p1, m1 } = await switchAgyToClaude(sessionsDir)

    // Claude native journal: real user prompts and tool_results have NO isMeta
    // (visible in CLI). The switch notice after them is held for the next message.
    // All carry bridge promptId.
    const claudeFile = nativeTranscriptPath(p1.segment)!
    const claudeRows = readLogEntries(claudeFile).map((i) => i.entry)
    const claudeUsers = claudeRows.filter((e) => e.type === 'user')
    expect(claudeUsers.length).toBeGreaterThanOrEqual(2)
    for (const u of claudeUsers) {
      expect(u.isMeta).toBeUndefined()
      expect((u as { promptId?: string }).promptId).toMatch(new RegExp(`^${BRIDGE_PROMPT_ID_PREFIX}`))
      expect(isBridgeRecord(u)).toBe(true)
    }
    const promptEntry = claudeUsers.find((u) => u.message?.content === 'Please read package.json')!
    expect(isVisibleEntry(promptEntry)).toBe(true)
    expect(classify(promptEntry as never)).toBe('user')
    expect(claudeRows.at(-1)!.type).toBe('assistant')
    expect(readHeldNotices(claudeFile).map((n) => n.content)).toEqual([expect.stringContaining('Model switched')])

    // Claude answers a new user prompt; SegmentPump copies ONLY Claude's new rows into unified log.
    const c1 = '00000000-0000-4000-8000-0000000000c1'
    const c2 = '00000000-0000-4000-8000-0000000000c2'
    const sid = p1.segment.nativeId!
    const live = [
      {
        type: 'user',
        uuid: c1,
        parentUuid: claudeRows.at(-1)!.uuid!,
        sessionId: sid,
        timestamp: ts(10),
        message: { role: 'user', content: 'What was the first prompt?' },
      },
      {
        type: 'assistant',
        uuid: c2,
        parentUuid: c1,
        sessionId: sid,
        timestamp: ts(11),
        message: {
          role: 'assistant',
          model: 'claude-sonnet-4-6',
          content: [{ type: 'text', text: 'Your first prompt was: Please read package.json' }],
        },
      },
    ]
    fs.appendFileSync(claudeFile, live.map((x) => JSON.stringify(x)).join('\n') + '\n')
    startSegmentPump(m1)!.stop()

    // Bridge chat reads unified log: each user prompt appears ONCE, switch divider appears ONCE.
    const logEntries = readLogEntries(unifiedLogPath(p1.ref)).map((i) => i.entry)
    const visibleUsers = logEntries.filter((e) => e.type === 'user' && isVisibleEntry(e))
    expect(visibleUsers.map((e) => e.message?.content)).toEqual([
      'Please read package.json',
      'What was the first prompt?',
    ])
    expect(logEntries.filter((e) => (e as { subtype?: string }).subtype === 'engine_switch')).toHaveLength(1)

    // Switch back Claude -> Antigravity: all prompts + both switches reach Antigravity without loss or duplication.
    const p2 = (await planSwitch({
      manifest: m1,
      sessionsDir,
      from: fromClaude(p1),
      target: { engine: 'antigravity', model: 'gemini-4-neon-high' },
      driver: { continuation: antigravityContinuation },
    }))!
    commitSwitch(p2)
    p2.existing = true
    await deliverSwitchTail(p2, antigravityContinuation, p2.segment.nativeId, true, true)
    const agySteps = readAgyStepTexts(p2.segment.nativeId!)
    expect(agySteps.filter((t) => t === 'Please read package.json')).toHaveLength(1)
    expect(agySteps.filter((t) => t === 'What was the first prompt?')).toHaveLength(1)
    expect(agySteps.some((t) => t.includes('from Antigravity (gemini-4-neon-high) to Claude'))).toBe(true)
    expect(agySteps.some((t) => t.includes('from Claude (claude-sonnet-4-6) to Antigravity'))).toBe(true)

    // portableTurns, buildHandoff, and digestOf keep prompts even if fed Claude's native file directly.
    const src = {
      conversationId: 'c',
      engine: 'claude' as const,
      model: 'claude-sonnet-4-6',
      target: 'antigravity' as const,
    }
    expect(
      portableTurns(readLogEntries(claudeFile), 'antigravity').some((t) => t.content === 'Please read package.json'),
    ).toBe(true)
    expect(buildHandoff(claudeRows, src)!.text).toContain('Please read package.json')
    expect((await digestOf(claudeFile))!.requests.map((r) => r.text)).toContain('Please read package.json')
  })

  it('A -> Claude -> Codex: prompts visible in Codex native items, Codex console, and once in Bridge chat', async () => {
    const sessionsDir = path.join(tmp, 'sessions')
    const { p1, m1 } = await switchAgyToClaude(sessionsDir)
    const injected: LogItem[] = []
    const codexMock: SwitchDriver = {
      continuation: {
        syncOpen: async (_t, items) => (injected.push(...items), { kind: 'delivered' }),
        seed: async (_t, items) => (injected.push(...items), { kind: 'seeded', nativeId: 'codex-t1' }),
      },
    }
    const p2 = (await planSwitch({
      manifest: m1,
      sessionsDir,
      from: fromClaude(p1),
      target: { engine: 'codex', model: 'gpt-5.4' },
      driver: codexMock,
    }))!
    commitSwitch(p2)
    const userMsgs = codexItems(injected, undefined, true)
      .filter((i) => i.type === 'message' && i.role === 'user')
      .map((i) => (i.type === 'message' ? i.content.map((p) => ('text' in p ? p.text : '')).join('') : ''))
    expect(userMsgs.filter((t) => t === 'Please read package.json')).toHaveLength(1)
    expect(userMsgs.some((t) => t.includes('from Antigravity (gemini-4-neon-high) to Claude'))).toBe(true)
    expect(userMsgs.some((t) => t.includes('from Claude (claude-sonnet-4-6) to ChatGPT'))).toBe(true)

    const consoleOut = await recentConsoleMessages(unifiedLogPath(p2.ref), null)
    expect(consoleOut).toContain('Please read package.json')
    expect(consoleOut).toContain('Read package.json.')
    expect(consoleOut).toContain('Antigravity (gemini-4-neon-high) → Claude (claude-sonnet-4-6)')
    expect(consoleOut).toContain('Claude (claude-sonnet-4-6) → ChatGPT (gpt-5.4)')
  })
})
