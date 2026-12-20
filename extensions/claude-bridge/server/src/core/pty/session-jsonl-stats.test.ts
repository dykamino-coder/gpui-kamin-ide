import { describe, expect, it } from 'vitest'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { accumulateJsonlStats, resetJsonlStats } from './session-jsonl-stats'
import type { PtySession } from '../types/pty'

const codexItem = (uuid: string): JsonlEntry =>
  ({
    type: 'assistant',
    uuid,
    engine: 'codex',
    message: { id: uuid, role: 'assistant', content: [{ type: 'text', text: 'x' }] },
  }) as unknown as JsonlEntry

const codexUsage = (uuid: string, input: number, cached: number, output: number): JsonlEntry =>
  ({
    type: 'system',
    subtype: 'api_usage',
    uuid,
    engine: 'codex',
    usage: {
      input_tokens: input,
      cache_read_input_tokens: cached,
      cache_creation_input_tokens: 0,
      output_tokens: output,
    },
  }) as unknown as JsonlEntry

describe('live session counters of a mixed Claude + codex chat', () => {
  it('counts distinct reports within a turn once across replay and tail', () => {
    const s = {} as PtySession
    for (let pass = 0; pass < 2; pass++) {
      resetJsonlStats(s)
      for (const id of ['usage:u:127', 'usage:u:254', 'usage:u:127', 'usage:u:254'])
        accumulateJsonlStats(s, codexUsage(id, 118, 0, 9))
      expect(s.assistantMessages).toBe(2)
      expect(s.totalTokens).toBe(254)
    }
  })
  it('rev59-10 replays the old untagged CHECKPOINT without inventing an answer or context', () => {
    const s = {} as PtySession
    resetJsonlStats(s)
    const identity = { sessionId: 'old', parentUuid: 'parent', timestamp: '2026-12-01T12:00:00Z' }
    for (const e of [
      codexUsage('answer', 300, 1700, 40),
      { type: 'system', subtype: 'engine_context', engine: 'codex', contextTokens: 1500 },
      { ...codexUsage('old-checkpoint', 9000, 2000, 100), ...identity },
      { type: 'system', subtype: 'compact_boundary', engine: 'codex', uuid: 'boundary', ...identity },
    ])
      accumulateJsonlStats(s, e as JsonlEntry)
    expect(s.assistantMessages).toBe(1)
    expect(s.contextTokens).toBe(1500)
    expect(s.totalTokens).toBe(13_140)
  })
  it('rev59-8 counts a cumulative maximum per conversation, including a new conversation after clear', () => {
    const s = {} as PtySession
    resetJsonlStats(s)
    const values = [0, 0.1, 0, 0.1, 0.04]
    for (const [n, costUsd] of values.entries()) {
      accumulateJsonlStats(s, {
        type: 'system',
        subtype: 'engine_cost',
        uuid: `cost-${n}`,
        sessionId: n === 4 ? 'new-conversation' : 'old-conversation',
        engine: 'antigravity',
        costMode: 'cumulative',
        costUsd,
      } as unknown as JsonlEntry)
    }
    expect(s.engineCosts?.antigravity?.usd).toBeCloseTo(0.14, 9)
  })

  it('rev59-10 records compression usage without an assistant response or replacing native context', () => {
    const s = {} as PtySession
    resetJsonlStats(s)
    for (const e of [
      codexUsage('answer', 300, 1700, 40),
      { type: 'system', subtype: 'engine_context', engine: 'codex', contextTokens: 1500 },
      { ...codexUsage('checkpoint', 9000, 2000, 100), usageKind: 'service' },
    ])
      accumulateJsonlStats(s, e as JsonlEntry)
    expect(s.assistantMessages).toBe(1)
    expect(s.contextTokens).toBe(1500)
    expect(s.totalTokens).toBe(13_140)
  })

  it('counts each codex usage line as one response and ignores its item lines', () => {
    const s = {} as PtySession
    resetJsonlStats(s)
    const entries: JsonlEntry[] = [
      { type: 'user', uuid: 'u1', message: { role: 'user', content: 'hi' } } as JsonlEntry,
      {
        type: 'assistant',
        uuid: 'a1',
        message: {
          id: 'msg-1',
          role: 'assistant',
          content: [],
          usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 90, cache_creation_input_tokens: 0 },
        },
      } as unknown as JsonlEntry,
      {
        type: 'user',
        uuid: 'u2',
        engine: 'codex',
        message: { role: 'user', content: 'next' },
      } as unknown as JsonlEntry,
      codexItem('r1'),
      codexItem('m1'),
      codexUsage('usage:t:1', 300, 1700, 40),
      codexItem('m2'),
      codexUsage('usage:t:2', 100, 2000, 60),
    ]
    for (const e of entries) accumulateJsonlStats(s, e)
    expect(s.userMessages).toBe(2)
    expect(s.assistantMessages).toBe(3)
    // Context = the latest response's whole input; total = input + output summed.
    expect(s.contextTokens).toBe(2100)
    expect(s.totalTokens).toBe(105 + 2040 + 2160)
  })
})
