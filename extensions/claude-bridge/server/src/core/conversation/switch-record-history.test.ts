import { home } from './chat-home.test-support'
import { claudeTextOf, readAgyStepTexts, row } from './switched-chat.test-support'
import 'reflect-metadata'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { handoffFromLog } from '../engine/digest-handoff'
import { digestOf } from '../engine/transcript-digest'
import { claudeRecords } from '../pty/claude-journal'
import { codexItems } from '../pty/codex-continuation'
import { antigravityContinuation } from '../pty/antigravity-journal'
import { UnifiedLog } from './unified-log'
import { readLogEntries } from './log-read'

const ts = (m: number) => `2026-12-05T10:${String(m).padStart(2, '0')}:00.000Z`

describe('synthetic switch records and authorship across all engines', () => {
  it('preserves full switch chain and assistant authorship across Claude -> Antigravity -> ChatGPT -> Claude', async () => {
    const logFile = path.join(home, 'conv.jsonl')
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
      cwd: home,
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
      { engine: 'antigravity', model: 'gemini-4-neon-high', settingsDir: home },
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
