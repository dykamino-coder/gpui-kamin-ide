import { expect, it, vi } from 'vitest'
import type { CostEntry, ConversationCostTotals } from '@kamin/bridge-contracts/conversation-cost'
import { conversationRecordKind } from '@kamin/bridge-contracts/conversation-records'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { SegmentIndexBuilder } from './segment-index-builder'
import { ConversationStatisticsFold } from './conversation-statistics'
import { ConversationCostPublisher } from './conversation-cost-publisher'

it('counts main prompts and answers once across mixed engines, compactions and split messages', () => {
  const f = new ConversationStatisticsFold()
  const index = new SegmentIndexBuilder()
  const record = (row: object) => {
    index.add(row as JsonlEntry)
    f.accept(row as CostEntry, index.toolCalls)
  }
  const user = { type: 'user', uuid: 'u', message: { content: 'Start' } }
  record(user)
  record(user)
  record({ ...user, uuid: 'compact', isCompactSummary: true })
  record({ type: 'user', uuid: 'result', message: { content: [{ type: 'tool_result', content: 'ok' }] } })
  const reply = {
    type: 'assistant',
    message: { id: 'a', content: 'Ready', usage: { input_tokens: 12, output_tokens: 3 } },
  }
  record(reply)
  record({ ...reply, message: { ...reply.message, usage: { input_tokens: 12, output_tokens: 5 } } })
  const call = { type: 'tool_use', name: 'Agent', id: 't', input: { subagent_type: 'reviewer' } }
  record({ type: 'assistant', message: { id: 'a', content: [call, call] } })
  record({ type: 'system', subtype: 'compact_boundary' })
  record({ type: 'assistant', engine: 'codex', message: { id: 'b', content: 'Found it' } })
  const usage = {
    type: 'system',
    uuid: 'usage',
    engine: 'codex',
    subtype: 'api_usage',
    usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 6, reasoning_output_tokens: 3 },
  }
  record(usage)
  record(usage)
  record({ ...usage, uuid: 'agy', engine: 'antigravity', usage: { input_tokens: 8, output_tokens: 4 } })
  expect(f.snapshot()).toEqual({
    userMessages: 1,
    assistantMessages: 2,
    tokens: 50,
    toolCalls: 1,
    compactions: 1,
    engines: ['claude', 'codex', 'antigravity'],
  })
})

it('distinguishes missing usage from measured zero', () => {
  const fold = new ConversationStatisticsFold()
  expect(fold.snapshot().tokens).toBeNull()
  fold.accept({ type: 'system', engine: 'codex', subtype: 'api_usage', usage: { output_tokens: 0 } })
  expect(fold.snapshot().tokens).toBe(0)
})

it('never lets a slow checkpoint replace a newer live result', async () => {
  const send = vi.fn()
  let resolve!: (value: ConversationCostTotals) => void
  const pending = new Promise<ConversationCostTotals>((done) => {
    resolve = done
  })
  const store = { read: () => pending, save: vi.fn(async () => {}) }
  const p = new ConversationCostPublisher(
    send,
    () => 20,
    () => 'anthropic',
    store,
  )
  try {
    p.accept({ type: 'system', subtype: 'compact_boundary' }, 20, 'example.jsonl')
    p.check()
    resolve({ cost: 5, engineCosts: [] })
    await pending
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]![0].statistics.compactions).toBe(1)
    expect(store.save).toHaveBeenCalledWith(send.mock.calls[0]![0], 20)
  } finally {
    p.dispose()
  }
})

it('counts the same replies as the history index without hiding error notices', () => {
  const index = new SegmentIndexBuilder()
  const fold = new ConversationStatisticsFold()
  const rows = [
    { type: 'assistant', isApiErrorMessage: true, message: { model: '<synthetic>', content: 'Retry later' } },
    { type: 'assistant', isApiErrorMessage: true, message: { content: 'Service unavailable' } },
    { type: 'assistant', model: '<synthetic>', message: { content: 'Interrupted' } },
    { type: 'assistant', message: { content: 'Retry later' } },
  ]
  for (const row of rows) {
    index.add(row as JsonlEntry)
    fold.accept(row)
    expect(conversationRecordKind(row)).toBe('assistant')
  }
  expect(index.build(false).counts).toEqual([1])
  expect(fold.snapshot().assistantMessages).toBe(1)
})
