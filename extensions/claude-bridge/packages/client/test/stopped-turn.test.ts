import { expect, it } from 'vitest'
import { turnBounds } from '../session/stopped-turn.js'

const user = (text: string) => ({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } })
const answer = { type: 'assistant', message: { content: [{ type: 'text', text: 'Done' }] } }
const result = { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }] } }
const STOP = user('[Request interrupted by user]')
const NOTE = { type: 'system', level: 'info', content: 'Interrupted by user' }

it.each([
  ['Claude Code, while it wrote', [user('Go'), answer, STOP]],
  ['Claude Code, during a tool', [result, user('[Request interrupted by user for tool use]')]],
  ['ChatGPT and Antigravity', [answer, NOTE]],
])('reads the stop in the rows of %s', (_engine, rows) => {
  expect(turnBounds(rows)).toEqual({ stopped: true, started: false })
})

it.each([['a message', user('Go on')], ['an answer that needed none', answer]])('%s after the stop is of a new turn', (_what, row) => {
  for (const stop of [STOP, NOTE]) expect(turnBounds([stop, row])).toEqual({ stopped: true, started: true })
})

it('without a stop only a message begins a turn', () => {
  expect(turnBounds([user('Go'), answer])).toEqual({ stopped: false, started: true })
  expect(turnBounds([answer, result])).toEqual({ stopped: false, started: false })
  expect(turnBounds([])).toEqual({ stopped: false, started: false })
})

it('a stopped agent and the words in a message are no stop of this chat', () => {
  expect(turnBounds([{ ...STOP, isSidechain: true }])).toEqual({ stopped: false, started: false })
  expect(turnBounds([user('What does "[Request interrupted by user]" mean?')]).stopped).toBe(false)
})
