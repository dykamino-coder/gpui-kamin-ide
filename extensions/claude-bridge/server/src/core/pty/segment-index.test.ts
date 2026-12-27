import { describe, it, expect } from 'vitest'
import { buildSegmentIndex, isVisibleEntry } from './segment-index'
import { SegmentIndexBuilder } from './segment-index-builder'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'

const ts = (i: number): string => `2026-07-${String(10 + i).padStart(2, '0')}T00:00:00.000Z`
const user = (i: number, text = 'hi'): JsonlEntry =>
  ({ type: 'user', uuid: `u${i}`, timestamp: ts(i), message: { role: 'user', content: text } }) as JsonlEntry
const assistant = (i: number, text = 'ok'): JsonlEntry =>
  ({
    type: 'assistant',
    uuid: `a${i}`,
    timestamp: ts(i),
    message: { role: 'assistant', content: [{ type: 'text', text }] },
  }) as JsonlEntry
const boundary = (i: number): JsonlEntry =>
  ({ type: 'system', uuid: `b${i}`, timestamp: ts(i), subtype: 'compact_boundary' }) as unknown as JsonlEntry
const noise = (type: string, i: number): JsonlEntry =>
  ({ type, uuid: `n${i}`, timestamp: ts(i) }) as unknown as JsonlEntry

it('continues the same tool totals past compaction, a checkpoint and switches of engine', () => {
  const index = new SegmentIndexBuilder()
  const use = (i: number, engine: string) =>
    ({
      ...assistant(i),
      engine,
      message: { role: 'assistant', content: [{ type: 'tool_use', id: 'same', name: 'mcp__local__Read', input: {} }] },
    }) as JsonlEntry
  const error = {
    ...user(2),
    engine: 'codex',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'same', is_error: true, content: '' }] },
  } as JsonlEntry
  index.add(use(0, 'claude'))
  index.add(boundary(1))
  index.add(use(2, 'codex'))
  const before = index.build()
  const resumed = SegmentIndexBuilder.resume(JSON.parse(JSON.stringify(index.checkpoint())))
  for (const builder of [index, index.clone(), resumed]) {
    builder.add(error)
    builder.add(error)
    builder.add(use(2, 'codex'))
    builder.add(use(3, 'antigravity'))
    expect(builder.build().toolUsage).toEqual([{ name: 'Read', count: 3, failed: 1, lastTs: ts(3) }])
    expect(builder.toolCalls).toBe(3)
  }
  expect(before.toolUsage).toEqual([{ name: 'Read', count: 2, failed: 0, lastTs: ts(2) }])
})

describe('isVisibleEntry', () => {
  it('counts real user/assistant turns', () => {
    expect(isVisibleEntry(user(0))).toBe(true)
    expect(isVisibleEntry(assistant(0))).toBe(true)
  })

  it('drops protocol-noise bookkeeping types (the count inflators)', () => {
    for (const t of [
      'permission-mode',
      'last-prompt',
      'mode',
      'queue-operation',
      'file-history-snapshot',
      'ai-title',
      'summary',
      'api-request',
      'api-request-shape',
      'api-request-blob',
      'api-request-resumed',
      'api-request-route',
      'cost-state',
      'atis-latch',
      'tools-used',
    ])
      expect(isVisibleEntry(noise(t, 0))).toBe(false)
  })

  it('drops CLI 2.1.322–2.1.327 bookkeeping rows and model-only attachments', () => {
    for (const t of [
      'session-owner',
      'resume-head-vouch',
      'repl-mode',
      'derived-from',
      'data-flow-records',
      'data-flow-incomplete',
    ])
      expect(isVisibleEntry(noise(t, 0))).toBe(false)
    for (const kind of [
      'message_pdf_reads',
      'widget_context_hint',
      'claude_app_notice',
      'file_unchanged',
      'output_limit_note',
      'agent_ask_notice',
      'linked_plugin_tools_note',
      'plugin_note',
      'tool_results_cut',
    ])
      expect(isVisibleEntry({ ...noise('attachment', 0), attachment: { type: kind } } as unknown as JsonlEntry)).toBe(
        false,
      )
  })

  it('drops compact_boundary dividers (counted structurally, not as content)', () => {
    expect(isVisibleEntry(boundary(3))).toBe(false)
  })

  it('drops a synthetic assistant "No response requested." turn', () => {
    expect(isVisibleEntry(assistant(0, 'No response requested.'))).toBe(false)
  })

  it('drops meta / caveat / tool-result user rows', () => {
    expect(isVisibleEntry({ ...user(0), isMeta: true } as JsonlEntry)).toBe(false)
    expect(isVisibleEntry(user(0, '<command-name>/reload-skills</command-name>'))).toBe(false)
    const toolResult = {
      type: 'user',
      uuid: 't',
      timestamp: ts(0),
      message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: 'r' }] },
    } as JsonlEntry
    expect(isVisibleEntry(toolResult)).toBe(false)
  })

  it('counts a tool-only assistant (folds into a card in the chat, still a visible entry)', () => {
    const toolUse = {
      type: 'assistant',
      uuid: 'a',
      timestamp: ts(0),
      message: { content: [{ type: 'tool_use', name: 'Read', input: {} }] },
    } as JsonlEntry
    expect(isVisibleEntry(toolUse)).toBe(true)
  })
})

describe('buildSegmentIndex', () => {
  it('splits at boundaries; counts[0]=original, counts[k+1]=after boundaries[k]', () => {
    // seg0: u0,u1 (+ noise ignored) | seg1: a3,a4 | seg2: u6
    const all: JsonlEntry[] = [
      user(0),
      noise('permission-mode', 0),
      user(1),
      boundary(2),
      assistant(3),
      assistant(4),
      boundary(5),
      user(6),
    ]
    const bounds = [3, 6] // indices of the boundary rows
    const idx = buildSegmentIndex(all, bounds)
    expect(idx.boundaries).toEqual([
      { ts: ts(2), turnStart: ts(1) },
      { ts: ts(5), turnStart: ts(1) },
    ])
    expect(idx.counts).toEqual([2, 2, 1])
  })

  it('no boundaries → one segment, counts = [visible]', () => {
    const idx = buildSegmentIndex([user(0), noise('mode', 0), assistant(1)], [])
    expect(idx.boundaries).toEqual([])
    expect(idx.counts).toEqual([2])
  })

  it('boundary rows themselves never inflate a count', () => {
    const all: JsonlEntry[] = [user(0), boundary(1), boundary(2), user(3)]
    // two consecutive boundaries: seg0=[u0], then an empty middle segment, then [u3]
    const idx = buildSegmentIndex(all, [1, 2])
    expect(idx.counts).toEqual([1, 0, 1])
  })

  it('a ts-less boundary is NOT emitted; its segment folds into the previous slot', () => {
    const noTs = { ...boundary(1), timestamp: undefined } as JsonlEntry
    const all: JsonlEntry[] = [user(0), noTs, user(2), user(3)]
    const idx = buildSegmentIndex(all, [1])
    expect(idx.boundaries).toEqual([]) // dropped — no place on the ts axis
    expect(idx.counts).toEqual([3]) // u0 + u2 + u3 merged (divider not counted)
  })

  it('keeps boundaries/counts aligned when only SOME boundaries lack ts', () => {
    const noTs = { ...boundary(4), timestamp: undefined } as JsonlEntry
    const all: JsonlEntry[] = [user(0), user(1), boundary(2), user(3), noTs, user(5)]
    const idx = buildSegmentIndex(all, [2, 4])
    expect(idx.boundaries).toEqual([{ ts: ts(2), turnStart: ts(1) }]) // only the ts-bearing one
    expect(idx.counts).toEqual([2, 2]) // [u0,u1] | [u3 + folded u5]
    expect(idx.counts.length).toBe(idx.boundaries.length + 1) // the invariant holds
  })
})

describe('turn start of a boundary', () => {
  const summary = (i: number): JsonlEntry =>
    ({ ...user(i, 'This session is being continued…'), isCompactSummary: true }) as JsonlEntry
  const result = (i: number): JsonlEntry =>
    ({
      type: 'user',
      uuid: `r${i}`,
      timestamp: ts(i),
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'x' }] },
    }) as JsonlEntry
  const meta = (i: number): JsonlEntry => ({ ...user(i, 'context'), isMeta: true }) as JsonlEntry

  it('names the prompt of the turn a compaction cut, not a summary, tool result or meta row', () => {
    // u1 asks; its turn runs on (a2, r3, m4), is compacted at b5 and goes on (s6, a7, r8);
    // a second compaction b9 cuts the same turn again.
    const all = [
      user(0),
      assistant(0),
      user(1),
      assistant(2),
      result(3),
      meta(4),
      boundary(5),
      summary(6),
      assistant(7),
      result(8),
      boundary(9),
    ]
    const idx = buildSegmentIndex(all, [6, 10])
    expect(idx.boundaries).toEqual([
      { ts: ts(5), turnStart: ts(1) },
      { ts: ts(9), turnStart: ts(1) },
    ])
    const builder = new SegmentIndexBuilder()
    for (const e of all) builder.add(e)
    const lists = { rows: [], end: 0 }
    expect(builder.build()).toEqual({ ...idx, lists, toolUsage: [] })
    expect(builder.clone().build()).toEqual({ ...idx, lists, toolUsage: [] })
  })

  it('has no turn start before the first prompt', () => {
    expect(buildSegmentIndex([assistant(0), boundary(1), user(2)], [1]).boundaries).toEqual([{ ts: ts(1) }])
  })
})
