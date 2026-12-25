// One fact for the chat's context meter, from what each engine itself reports.
// Shapes are recorded ones (numbers only): codex 0.173 token reports, agy 1.5.x
// status lines and a Claude status line.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import { CodexTranscriptProjector, codexContextFact } from '../codex/transcript'
import { agyContextReading } from './antigravity-context'
import { AntigravityTranscript } from './antigravity-transcript'
import { CodexSessionBinding } from './codex-session-binding'
import { codexPlanUsage } from './session-codex-usage'
import { engineContextUsage, parseSessionStatus } from '@kamin/bridge-contracts/session-usage'

const tokens = (input: number, cached: number, output: number, total: number) => ({
  inputTokens: input,
  cachedInputTokens: cached,
  cacheWriteInputTokens: 0,
  outputTokens: output,
  reasoningOutputTokens: 0,
  totalTokens: total,
})
// codex token reports of one thread (model_context_window 475000): the report
// before the first turn (instructions only), after it, and an empty one.
const codexBeforeTurn = tokens(0, 0, 0, 9288)
const codexAfterTurn = tokens(21450, 19072, 18, 21468)
const codexEmpty = tokens(0, 0, 0, 0)
const usage = (last: ReturnType<typeof tokens>, contextWindow: number | null) =>
  ({
    kind: 'usage',
    threadId: 't',
    at: Date.UTC(2026, 11, 4, 10, 38, 57),
    turnId: 'u',
    last,
    total: last,
    contextWindow,
  }) as Extract<AgentEvent, { kind: 'usage' }>

// agy status line context_window: after a turn, before any, while starting.
const agyAfterTurn = {
  total_input_tokens: 30681,
  total_output_tokens: 23,
  context_window_size: 1048576,
  used_percentage: 2.9259681701660156,
  remaining_percentage: 97.07403182983398,
  current_usage: { input_tokens: 22477, output_tokens: 23, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
}
const agyBeforeTurn = {
  total_input_tokens: 0,
  total_output_tokens: 0,
  context_window_size: 1048576,
  used_percentage: 0,
  remaining_percentage: 100,
  current_usage: null,
}
const agyStarting = { ...agyBeforeTurn, context_window_size: 0, remaining_percentage: 0 }

describe('codex: its own count of its context window', () => {
  it('resumes without appending the last report again and retains a new total in the same turn', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-replay-'))
    try {
      const file = path.join(dir, 't.jsonl')
      const report = usage(codexAfterTurn, 475000)
      const rows = new CodexTranscriptProjector().project(report)
      fs.writeFileSync(file, rows.map((row) => JSON.stringify(row) + '\n').join(''))
      let emit!: (event: AgentEvent) => void
      const agent = {
        conversationId: () => 't',
        events: {
          subscribe: (cb: typeof emit) => {
            emit = cb
            return () => {}
          },
        },
        subagents: { subscribe: () => () => {}, ids: [] },
      }
      new CodexSessionBinding(
        { engine: 'codex', settingsDir: dir, clients: new Set() } as any,
        agent as any,
        { account: { limits: async () => null }, models: { known: () => undefined } } as any,
        file,
      )
      emit({ ...report, at: report.at + 1 })
      const next = { ...report, total: { ...report.total, totalTokens: 42936 } }
      emit(next)
      emit(next)
      expect(
        fs
          .readFileSync(file, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line).uuid),
      ).toEqual(['usage:u:21468', 'context:u:21468', 'usage:u:42936', 'context:u:42936'])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('is the last report total of the model window; an empty report says nothing', () => {
    expect(codexContextFact(usage(codexAfterTurn, 475000))).toEqual({ tokens: 21468, window: 475000 })
    expect(codexContextFact(usage(codexBeforeTurn, 475000))).toEqual({ tokens: 9288, window: 475000 })
    expect(codexContextFact(usage(codexAfterTurn, null))).toEqual({ tokens: 21468, window: null })
    expect(codexContextFact(usage(codexEmpty, 475000))).toBeNull()
  })

  it('is recorded in the journal beside the response usage, off the chat chain', () => {
    const p = new CodexTranscriptProjector()
    p.setModel('gpt-6.2-sol')
    const [user] = p.project({
      kind: 'message.user',
      threadId: 't',
      at: 0,
      id: 'q',
      turnId: 'u',
      text: 'q',
    } as AgentEvent)
    const rows = p.project(usage(codexAfterTurn, 475000))
    expect(rows.map((row) => row.subtype)).toEqual(['api_usage', 'engine_context'])
    expect(rows[1]).toMatchObject({
      type: 'system',
      engine: 'codex',
      contextTokens: 21468,
      contextWindow: 475000,
      parentUuid: user!.uuid,
    })
    const [reply] = p.project({
      kind: 'message.assistant',
      threadId: 't',
      at: 1,
      id: 'a',
      turnId: 'u',
      text: 'a',
    } as AgentEvent)
    expect(reply!.parentUuid).toBe(user!.uuid)
    expect(p.project(usage(codexEmpty, 475000))).toEqual([])
  })

  it('reaches the chat row with the plan windows, or alone when the plan read fails', () => {
    const fact = codexContextFact(usage(codexAfterTurn, 475000))!
    const at = '2026-12-04T10:38:57.000Z'
    expect(codexPlanUsage(null, 'gpt-6.2-sol', 'high', { fact, at })).toMatchObject({
      windows: [],
      contextTokens: 21468,
      contextPercent: 5,
      contextWindowSize: 475000,
      autoCompactAt: 500_000,
      observedAt: at,
      engine: 'codex',
    })
    // The catalog's window caps codex's point at 90 %: 272k → 244,800.
    expect(codexPlanUsage(null, 'gpt-6.2-sol', 'high', { fact, at }, 244_800).autoCompactAt).toBe(244_800)
    const unknown = codexPlanUsage(null, 'gpt-6.2-sol', 'high')
    expect(unknown.contextPercent).toBeNull()
    expect(unknown).not.toHaveProperty('contextTokens')
  })
})

describe('Antigravity: its status line count, zero included', () => {
  it('keeps raw capacity separate from the agy 1.5.30 compaction ceiling', () => {
    const reading = { ...agyAfterTurn, used_percentage: 50 }
    expect(agyContextReading(reading, 469200)).toEqual({ window: 1048576, fact: { tokens: 234600, window: 1048576 } })
    expect(agyContextReading(reading, 0)?.fact).toBeNull()
    expect(agyContextReading({ ...reading, context_window_size: 200000 }, 469200)?.fact?.tokens).toBe(100000)
  })

  it('reads the recorded status lines', () => {
    expect(agyContextReading(agyAfterTurn)).toEqual({ window: 1048576, fact: { tokens: 30681, window: 1048576 } })
    // Nothing measured yet: the window is known, the occupancy is not.
    expect(agyContextReading(agyBeforeTurn)).toEqual({ window: 1048576, fact: null })
    expect(agyContextReading(agyStarting)).toBeNull()
    // A measured zero is a reading, not a missing one.
    expect(agyContextReading({ ...agyBeforeTurn, current_usage: agyAfterTurn.current_usage })).toEqual({
      window: 1048576,
      fact: { tokens: 0, window: 1048576 },
    })
  })

  describe('in the journal', () => {
    let root: string
    beforeEach(() => {
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-context-'))
    })
    afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

    it('records the count with the window it is counted in, a zero as well', () => {
      const input = path.join(root, 'transcript.jsonl')
      const output = path.join(root, 'projected.jsonl')
      fs.writeFileSync(input, '')
      const transcript = new AntigravityTranscript(input, output, 'native', () => {})
      transcript.context(0, 1048576)
      transcript.context(30681, 1048576)
      const rows = fs
        .readFileSync(output, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
      expect(rows.map((row) => [row.subtype, row.contextTokens, row.contextWindow])).toEqual([
        ['engine_context', 0, 1048576],
        ['engine_context', 30681, 1048576],
      ])
    })
  })
})

describe('one snapshot for every engine', () => {
  it('says the same thing for the same count, whichever engine reports it', () => {
    const fact = { tokens: 30681, window: 1048576 }
    const claude = parseSessionStatus({
      observedAt: '2026-12-08T00:00:00Z',
      context: { tokens: 30681, size: 1048576, used_percentage: 3 },
    })!
    const codex = codexPlanUsage(null, null, null, { fact, at: '2026-12-08T00:00:00Z' })
    const antigravity = engineContextUsage(fact)
    const fields = (u: {
      contextTokens?: number | null
      contextPercent: number | null
      contextWindowSize: number | null
    }) => ({
      contextTokens: u.contextTokens,
      contextPercent: u.contextPercent,
      contextWindowSize: u.contextWindowSize,
    })
    expect(fields(codex)).toEqual(fields(claude))
    expect(fields(antigravity)).toEqual(fields(claude))
    expect(fields(claude)).toEqual({ contextTokens: 30681, contextPercent: 3, contextWindowSize: 1048576 })
  })

  it('keeps zero and unknown apart', () => {
    expect(engineContextUsage({ tokens: 0, window: 1048576 })).toEqual({
      contextTokens: 0,
      contextPercent: 0,
      contextWindowSize: 1048576,
    })
    expect(engineContextUsage(null, 1048576)).toEqual({ contextPercent: null, contextWindowSize: 1048576 })
  })
})
