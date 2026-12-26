// INC-2026-0227: the page lets go of old rows only up to where the task lists were
// read. The lists go out when they change, so that place has to go out without them.
import { expect, it } from 'vitest'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { SegmentIndexBuilder } from './segment-index-builder'

const call = (id: string, name: string, input: object) =>
  ({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] },
  }) as unknown as JsonlEntry
const failure = (id: string) =>
  ({
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: 'no' }] },
  }) as unknown as JsonlEntry

it('tells how far the lists were read when they did not change', () => {
  const builder = new SegmentIndexBuilder()
  builder.add(call('t', 'TodoWrite', { todos: [{ content: 'a', status: 'pending', activeForm: 'a' }] }), 0, 100)
  const first = builder.build()
  expect(first.lists).toMatchObject({ end: 100 })
  expect(first).not.toHaveProperty('listsReadTo')

  builder.add(call('b', 'Bash', { command: 'x' }), 100, 200)
  builder.add(failure('b'), 200, 300)
  const second = builder.build()
  expect(second).not.toHaveProperty('lists')
  expect(second.listsReadTo).toBe(300)
})
