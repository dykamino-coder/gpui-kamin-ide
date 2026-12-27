import { expect, it } from 'vitest'
import { activeBranchIds, isMainChatUserEntry, parseMcpTaskNotification, type BranchRow } from '../transcript.js'

const prompt = (uuid: string, parentUuid?: string | null): BranchRow =>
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

const talk: BranchRow[] = [prompt('one', null), { type: 'assistant', uuid: 'a1', parentUuid: 'one' },
  prompt('two', 'a1'), { type: 'assistant', uuid: 'a2', parentUuid: 'two' },
  prompt('three', 'a2'), { type: 'assistant', uuid: 'a3', parentUuid: 'three' }]
const notice = (uuid: string, parentUuid: string, from: unknown, name = 'kamin-bridge.rewind'): BranchRow =>
  ({ type: 'system', uuid, parentUuid, pluginRow: { name, data: { from } } })

it('a rewind notice drops the turns behind it before any message follows', () => {
  expect(activeBranchIds([...talk, notice('n', 'a1', 'two')])).toEqual(new Set(['one', 'a1', 'n']))
  expect(activeBranchIds([...talk, notice('n', 'a1', 'two'), prompt('four', 'n')])).toEqual(new Set(['one', 'a1', 'n', 'four']))
  // Twice in a row, and back behind the first notice.
  const twice = [...talk, notice('n', 'a2', 'three'), notice('m', 'a1', 'two')]
  expect(activeBranchIds(twice)).toEqual(new Set(['one', 'a1', 'm']))
})

it('a rewind to the start drops everything, although the CLI names a dropped row there', () => {
  expect(activeBranchIds([...talk, notice('n', 'a3', 'one')])).toEqual(new Set(['n']))
  expect(activeBranchIds([...talk, notice('n', 'a3', 'one'), prompt('four', 'n')])).toEqual(new Set(['n', 'four']))
})

it('a row of another plugin, or one that names no message, is no rewind', () => {
  const all = new Set(['one', 'a1', 'two', 'a2', 'three', 'a3', 'n'])
  expect(activeBranchIds([...talk, notice('n', 'a3', 'two', 'other.rewind')])).toEqual(all)
  expect(activeBranchIds([...talk, notice('n', 'a3', undefined)])).toEqual(all)
})
