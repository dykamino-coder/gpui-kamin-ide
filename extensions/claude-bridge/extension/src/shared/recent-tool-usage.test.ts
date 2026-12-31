import { expect, it } from 'vitest'
import { recentToolUsage } from '@kamin/bridge-client/transcript'

const call = (id: string, name = 'Read') => ({ type: 'tool_use', id, name })
const result = (id: string) => ({ type: 'tool_result', tool_use_id: id, content: 'result-' + id })
const row = (type: string, ...content: unknown[]) => ({ type, message: { content } })

it('keeps only the selected calls and their results without changing mixed cached rows', () => {
  const read = call('b', 'mcp__my_tools__Read')
  const calls = row('assistant', call('a'), call('c', 'Write'), read, { type: 'text', text: 'other' })
  const results = row('user', result('a'), result('b'), result('c'))
  const pending = row('assistant', call('d'))
  expect(recentToolUsage([calls, pending, results], 'Read', 2))
    .toEqual([row('assistant', read), pending, row('user', result('b'))])
  expect(calls.message.content).toHaveLength(4)
  expect(results.message.content).toHaveLength(3)
})

it('pairs a late page with an earlier delivered result and ranks live calls above both', () => {
  const live = row('assistant', call('live'))
  const answer = { ...row('user', result('b')), _pos: 30 }
  const page = { ...row('assistant', call('b')), _pos: 20 }
  const entries = [answer, live, page, { ...row('assistant', call('a')), _pos: 10 }]
  expect(recentToolUsage(entries, 'Read', 2)).toEqual([page, answer, live])
  expect(recentToolUsage(entries, 'Read', 1)).toEqual([live])
  expect(recentToolUsage(entries, 'Read', 0)).toEqual([])
})

it('does not count replayed ids twice and keeps incomplete calls', () => {
  const first = row('assistant', call('a'))
  const replayed = row('assistant', call('b'))
  expect(recentToolUsage([first, row('assistant', call('b')), replayed], 'Read', 2)).toEqual([first, replayed])
})
