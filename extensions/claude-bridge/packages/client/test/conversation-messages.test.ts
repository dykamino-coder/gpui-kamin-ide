import { expect, it } from 'vitest'
import {
  ConversationMessageCounter, conversationRecordKind, countConversationMessages, isSubagentRecord,
  type JsonlEntry,
} from '../transcript.js'

it('counts prompts and split answers once across replay, pause and resume', () => {
  const question: JsonlEntry = { type: 'attachment', uuid: 'q', attachment: { type: 'queued_command', prompt: 'Question' } }
  const start: JsonlEntry = { type: 'assistant', uuid: 'a', message: { id: 'answer', content: 'Checking' } }
  const end: JsonlEntry = { ...start, uuid: 'b', message: { id: 'answer', content: 'Ready' } }
  const call = { ...start, uuid: 'tool', message: { content: [{ type: 'tool_use', id: 'call', name: 'Agent' }] } }
  const child = { ...start, uuid: 'child', message: { id: 'other', content: 'Done' }, subagentId: 'child' }
  const notice = { ...start, uuid: 'notice', message: { content: 'Retry', model: '<synthetic>' } }
  const rows = [question, call, start, child, notice, end, question]
  expect(rows.map(conversationRecordKind)).toEqual(['human', 'tool', 'assistant', 'teammate', 'assistant', 'assistant', 'human'])
  expect(countConversationMessages(rows)).toBe(2)
  const counter = new ConversationMessageCounter()
  expect(rows.slice(0, 3).map(row => counter.add(row))).toEqual([1, 0, 1])
  const resumed = ConversationMessageCounter.resume(counter.checkpoint())
  expect(rows.map(row => resumed.add(row))).toEqual(rows.map(() => 0))
  expect(resumed.add({ ...start, uuid: 'new', message: { content: 'Another reply' } })).toBe(1)
})

it('a nested agent receipt is part of the main conversation', () => {
  const row = { type: 'user', isSidechain: false, toolUseResult: { agentId: 'helper' },
    message: { content: [{ type: 'tool_result', tool_use_id: 'call', content: 'Complete' }] } }
  expect(isSubagentRecord(row)).toBe(false)
  expect(conversationRecordKind(row)).toBe('tool')
})
