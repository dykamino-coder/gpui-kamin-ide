import { expect, it } from 'vitest'
import { activeBranchIds, isMainChatUserEntry, parseMcpTaskNotification, type BranchRow } from '../transcript.js'

const prompt = (uuid: string, parentUuid?: string): BranchRow =>
  ({ type: 'user', uuid, parentUuid, message: { content: 'same' } })

it('does not infer a rewind from sibling prompts without any ancestry', () => {
  const rows = [prompt('one'), { ...prompt('child'), isSidechain: true }, prompt('two')]
  expect(activeBranchIds(rows)).toEqual(new Set(['one', 'two']))
  expect(rows.filter(isMainChatUserEntry).map(row => row.uuid)).toEqual(['one', 'two'])
})

it('keeps a service fork and discards the abandoned subtree even when a streaming stub arrives last', () => {
  const rows = [prompt('start'), { type: 'assistant', uuid: 'a', parentUuid: 'start' },
    prompt('old', 'a'), { type: 'assistant', uuid: 'discard', parentUuid: 'old' },
    prompt('new', 'a'), { type: 'assistant', uuid: 'keep', parentUuid: 'new' },
    { type: 'system', uuid: 'event', parentUuid: 'a' }, { type: 'assistant', uuid: 'stub', __streaming: true }]
  expect(activeBranchIds(rows)).toEqual(new Set(['start', 'a', 'new', 'keep', 'event']))
})

it('a late child reply cannot select a branch the user has already left', () => {
  const rows = [prompt('start'), { type: 'assistant', uuid: 'a', parentUuid: 'start' },
    prompt('old', 'a'), { type: 'assistant', uuid: 'discard', parentUuid: 'old' },
    prompt('new', 'a'), { type: 'assistant', uuid: 'keep', parentUuid: 'new' }]
  for (const origin of [{ agentId: 'child' }, { subagentId: 'child' }, { isSidechain: true }]) {
    const child = { type: 'assistant', uuid: 'child', parentUuid: 'discard', ...origin }
    expect(activeBranchIds([...rows, child])).toEqual(new Set(['start', 'a', 'new', 'keep']))
  }
})

it('distinguishes task notices from user text in a portable client', () => {
  const content = 'MCP task task-1 (workspace/Read) completed.'
  expect(parseMcpTaskNotification(content)).toEqual({ taskId: 'task-1', tool: 'Read', status: 'completed' })
  expect(isMainChatUserEntry({ type: 'user', message: { content } })).toBe(false)
  expect(isMainChatUserEntry({ type: 'user', message: { content: 'What is this? ' + content } })).toBe(true)
})
