import { expect, it } from 'vitest'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { buildHandoff } from './handoff'
import type { HandoffSource } from './handoff-source'
import { fromDigest } from './handoff-text'
import { TurnDigest } from './turn-digest'

const source: HandoffSource = { conversationId: 'chat', engine: 'claude', model: null, target: 'codex' }
const budget = 8000
const entry = (type: 'assistant' | 'user', content: string) =>
  ({ type, message: { role: type, content } }) as JsonlEntry

it('bounds a growing reply across checkpoints without changing the rendered bytes or turn count', () => {
  const messages = Array.from({ length: 512 }, (_, i) => entry('assistant', '字🔵'.repeat(160) + i))
  const d = new TurnDigest(budget)
  messages.slice(0, 450).forEach((e, i) => d.add(e, i))
  const snapshot = d.snapshot()
  expect(Buffer.byteLength(JSON.stringify(snapshot))).toBeLessThan(3 * budget)
  const resumed = TurnDigest.restore(JSON.parse(JSON.stringify(snapshot)))
  messages.slice(450).forEach((e, i) => resumed.add(e, i + 450))
  const result = fromDigest(resumed.finish(), source, budget)!
  expect(result).toEqual(buildHandoff(messages, source, { budgetBytes: budget }))
  expect(result.turns).toBe(1)
  expect(result.text).toContain('🔵511')
  expect(result.text).not.toContain('�')
  expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(budget)
})

it('keeps the original request preview and its normalized length after a restart and more pieces', () => {
  const d = new TurnDigest(budget)
  d.add(entry('user', 'first' + ' '.repeat(50000) + 'part'))
  const resumed = d.clone()
  resumed.add(entry('user', 'next\n\tpiece ' + 'x'.repeat(25000)))
  resumed.add(entry('assistant', 'done'))
  const line = resumed.snapshot().requests[0]!.line
  expect(line).toBe('- first part next piece ' + 'x'.repeat(178) + '… (25022 chars)')
  expect(d.snapshot().requests).toEqual([])
  expect(d.clone().finish().requests[0]!.line).toBe('- first part')
})

it('reads unbounded legacy checkpoints and preserves the byte count for a partially displayed earlier turn', () => {
  const text = 'начало ' + 'r'.repeat(50000) + ' final'
  const d = new TurnDigest(budget)
  d.add(entry('user', text))
  const legacy = d.snapshot()
  const turn = legacy.kept[0]!
  turn.text = text
  delete turn.request
  delete turn.omitted
  const resumed = TurnDigest.restore(legacy)
  expect(Buffer.byteLength(resumed.kept[0]!.text)).toBeLessThanOrEqual(budget)
  resumed.add(entry('assistant', 'ok'))
  const result = fromDigest(resumed.finish(), source, budget)!
  const match = result.text.match(/User: \[… first (\d+) bytes cut …\](r+ final)/)!
  expect(Number(match[1]) + Buffer.byteLength(match[2]!)).toBe(Buffer.byteLength(text))
  expect(result.text).toContain('Assistant [Claude]: ok')
})
