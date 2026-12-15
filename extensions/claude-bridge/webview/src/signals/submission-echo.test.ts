import { expect, it } from 'vitest'
import { pendingSubmissionRows } from './submission-rows'
import type { Submission } from './submissions'
import type { JsonlEntryData } from '../types/jsonl'
import type { QueueEntry } from '@kamin/bridge-submissions'

const send = (id: string, extra: Partial<Submission> = {}): Submission => ({
  id, text: 'hello world', engine: 'codex', timestamp: '2026-12-15T10:00:00Z',
  state: 'read', originatedHere: true, afterOrd: 0, ...extra,
}) as Submission
const row = (extra: Partial<QueueEntry> = {}): JsonlEntryData => ({
  type: 'user', uuid: 'stored', _ord: 1, message: { content: 'hello world' }, ...extra,
}) as JsonlEntryData

it('does not hide a main send behind an agentId-only child row', () => {
  expect(pendingSubmissionRows([row({ agentId: 'child' })], [send('one')])).toHaveLength(1)
})

it.each(['agentId', 'subagentId', 'isSidechain', 'isMeta'])('a %s record hides no main send, by text or by UUID', (flag) => {
  const child = row({ [flag]: flag.endsWith('Id') ? 'child' : true })
  expect(pendingSubmissionRows([child], [send('one')])).toHaveLength(1)
  expect(pendingSubmissionRows([child], [send('one', { uuid: 'stored' })])).toHaveLength(1)
})

it('checks a known UUID before text', () => {
  expect(pendingSubmissionRows([row({ message: { content: 'CLI transformed' } })], [send('one', { uuid: 'stored' })])).toEqual([])
  expect(pendingSubmissionRows([row({ uuid: 'other' })], [send('one', { uuid: 'stored' })])).toHaveLength(1)
})

it('one record hides one of two identical sends', () => {
  expect(pendingSubmissionRows([row()], [send('one'), send('two')]).map(item => item.submissionId)).toEqual(['two'])
})

it('does not let the second identical send claim the first send matchedRow', () => {
  const first = send('one', { committed: true, matchedRow: 'uuid:stored' })
  expect(pendingSubmissionRows([row()], [first, send('two')]).map(item => item.submissionId)).toEqual(['two'])
})

it('uses common whitespace and pasted-input normalization for temporary hiding', () => {
  const entry = row({ message: { content: '<pasted_content id="p">\nhello\n world\n</pasted_content id="p">' } })
  const item = send('one')
  expect(pendingSubmissionRows([entry], [item])).toEqual([])
  expect(item.committed).toBeUndefined()
})

it('prefers explicit submission identity to text', () => {
  expect(pendingSubmissionRows([row({ submissionId: 'one', message: { content: 'CLI transformed' } })], [send('one')])).toEqual([])
})

it.each(['hello world', ' hello world ', 'hello  world', 'hello\tworld', 'hello\r\nworld', 'hello\u00a0world', 'hello\u2028world'])(
  'compares canonical and noncanonical whitespace consistently: %j', (content) => {
    expect(pendingSubmissionRows([row({ message: { content } })], [send('one')])).toEqual([])
  },
)
