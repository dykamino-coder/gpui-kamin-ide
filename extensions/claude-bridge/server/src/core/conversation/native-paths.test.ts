import { expect, it } from 'vitest'
import { ownConversationId, transcriptIdOf } from './native-paths'

it.each([
  ['1c4c259a-caaa-4234-b76e-956f6f639488.jsonl', '1c4c259a-caaa-4234-b76e-956f6f639488'],
  ['agent-7.jsonl', 'agent-7'],
  ['chat.jsonl.bridge-switches.jsonl', undefined],
  ['chat.jsonl.bridge-notices.jsonl', undefined],
  ['chat.jsonl.steps', undefined],
  ['chat.jsonl.bak-1-tail-2', undefined],
])('%s is the transcript of %s', (name, id) => {
  expect(transcriptIdOf(name)).toBe(id)
})

it('gives back the chat of an id taken from a side file', () => {
  expect(ownConversationId('chat.jsonl.bridge-switches')).toBe('chat')
  expect(ownConversationId('chat')).toBe('chat')
})
