import { expect, it } from 'vitest'
import type { ChatRow } from '../view/chat-row.js'
import { serviceLabel } from '../view/services/index.js'
import { groupChatSegment } from '../view/visible-rows.js'

// Live on 3118: one failure of a hook stood in the chat twice, in red without a
// name and in yellow with it, and after a restart only the first was left.
const failed = (uuid: string, over: object = {}): ChatRow => ({
  type: 'attachment', uuid, parentUuid: 'p', timestamp: '2026-12-31T20:23:37.609Z',
  attachment: { type: 'hook_non_blocking_error', hookEvent: 'UserPromptSubmit', exitCode: 1, command: 'node -e …',
    stderr: 'Failed with non-blocking status code: The settings file is missing.', ...over },
} as unknown as ChatRow)
const said = (uuid: string, event = 'UserPromptSubmit'): ChatRow => ({
  type: 'system', level: 'warning', uuid, timestamp: '2026-12-31T20:23:37.700Z',
  content: `Hook ${event} (plugin vrp@home) "check" failed with exit code 1: the chat went on without it.`,
} as unknown as ChatRow)
const message = (uuid: string): ChatRow => ({ type: 'user', uuid, message: { role: 'user', content: 'hi' } } as unknown as ChatRow)
const told = (rows: ChatRow[]) => groupChatSegment(rows).map(row => [row.uuid, serviceLabel(row)])

it('tells one failure once, with the name of the plugin', () => {
  expect(told([failed('a'), said('b')])).toEqual([['b', 'The vrp plugin’s user prompt submit hook failed. You can keep chatting without it.']])
})

// Live on 3120: two hooks failed at once, and a message, an error and the line
// of the other hook stood between each record and the line of the server.
it('tells it once however far below the server wrote it', () => {
  const line = (uuid: string, event: string, hookRecord: string) => ({ ...said(uuid, event), hookRecord })
  const rows = [
    failed('a', { hookEvent: 'SessionStart' }), message('m'), failed('b'), message('n'), message('o'), message('p'),
    line('c', 'SessionStart', 'a'), line('d', 'UserPromptSubmit', 'b'), failed('e'),
  ]
  expect(told(rows).map(([uuid]) => uuid).filter(uuid => 'abcde'.includes(uuid!))).toEqual(['c', 'd', 'e'])
})

it('keeps a record the near line is not about', () => {
  expect(told([failed('a'), { ...said('b'), hookRecord: 'x' }]).map(([uuid]) => uuid)).toEqual(['a', 'b'])
})

// Live on 3121: each start of the program wrote the line again, and a chat
// nobody had written in since was a column of them.
it('tells the same failure of a start hook once until something is said', () => {
  const start = (uuid: string, stderr = 'boom') => failed(uuid, { hookEvent: 'SessionStart', stderr })
  const line = (uuid: string) => said(uuid, 'SessionStart')
  const shown = (rows: ChatRow[]) => told(rows).map(([uuid]) => uuid)
  expect(shown([start('a'), message('m'), start('b'), start('c', 'other'), start('d'), start('e')])).toEqual(['a', 'm', 'c', 'e'])
  expect(shown([line('a'), line('b'), message('m'), line('c')]), 'lines of the server alone').toEqual(['b', 'm', 'c'])
  expect(shown([failed('a'), failed('b')]), 'each of the others is of its own message').toEqual(['a', 'b'])
})

it('says in plain words what only the CLI recorded', () => {
  const [row] = groupChatSegment([failed('a')])
  expect(row).toMatchObject({ uuid: 'a', parentUuid: 'p', type: 'system', level: 'warning' })
  expect(serviceLabel(row!)).toBe('A user prompt submit hook failed. You can keep chatting without it.')
  expect(row!.content).toContain('The settings file is missing.')
  expect(row!.content).not.toContain('node -e')
  expect(told([failed('a', { type: 'hook_cancelled', stderr: undefined, timedOut: true })]))
    .toEqual([['a', 'A user prompt submit hook timed out. You can keep chatting without it.']])
  expect(told([failed('a', { hookEvent: 'PreToolUse' })])).toEqual([['a', 'A pre-tool hook failed. The tool ran without this check.']])
})

it('keeps the failure of another hook and a hook that was only cancelled', () => {
  expect(told([failed('a'), said('b', 'PostToolUse')]).map(([uuid]) => uuid)).toEqual(['a', 'b'])
  expect(told([failed('a', { type: 'hook_cancelled' })])).toEqual([['a', 'A hook was cancelled']])
})
