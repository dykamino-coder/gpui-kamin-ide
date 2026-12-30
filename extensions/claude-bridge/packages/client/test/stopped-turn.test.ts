import { expect, it } from 'vitest'
import { turnBounds, workOf } from '../session/stopped-turn.js'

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
  expect(turnBounds(rows)).toEqual({ stopped: true, started: false, finished: false })
})

it.each([['a message', user('Go on')], ['an answer that needed none', answer]])('%s after the stop is of a new turn', (_what, row) => {
  for (const stop of [STOP, NOTE]) expect(turnBounds([stop, row])).toEqual({ stopped: true, started: true, finished: false })
})

it.each([['end_turn', true], ['max_tokens', true], ['tool_use', false], [null, false], [undefined, false]])(
  'an answer with the stop reason %s ends its turn: %s', (stop_reason, finished) => {
    const row = { ...answer, message: { ...answer.message, stop_reason } }
    expect(turnBounds([user('Go'), row]).finished).toBe(finished)
    // An answer before the newest one was not the last.
    expect(turnBounds([row, answer]).finished).toBe(false)
  })

it('without a stop only a message begins a turn', () => {
  expect(turnBounds([user('Go'), answer])).toEqual({ stopped: false, started: true, finished: false })
  expect(turnBounds([answer, result])).toEqual({ stopped: false, started: false, finished: false })
  expect(turnBounds([])).toEqual({ stopped: false, started: false, finished: false })
})

it('a stopped agent and the words in a message are no stop of this chat', () => {
  expect(turnBounds([{ ...STOP, isSidechain: true }])).toEqual({ stopped: false, started: false, finished: false })
  expect(turnBounds([user('What does "[Request interrupted by user]" mean?')]).stopped).toBe(false)
})

it('tells a command of the console from a turn', () => {
  const command = { type: 'system', subtype: 'local_command', content: '<command-name>/reload-skills</command-name>' }
  const output = { type: 'system', subtype: 'local_command', content: '<local-command-stdout>Reloaded skills: 48</local-command-stdout>' }
  expect(workOf([command, output])).toBe('command')
  expect(workOf([command, user('Go')])).toBe('turn')
  expect(workOf([{ ...user('Go'), isSidechain: true }])).toBeUndefined()
  expect(workOf([{ type: 'attachment', attachment: { type: 'skill_listing' } }])).toBeUndefined()
})
