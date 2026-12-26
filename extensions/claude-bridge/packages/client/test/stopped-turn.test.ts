import { expect, it } from 'vitest'
import { lastTurnStopped } from '../session/stopped-turn.js'

const user = (text: string) => ({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } })
const answer = { type: 'assistant', message: { content: [{ type: 'text', text: 'Done' }] } }

it.each([
  ['Claude Code, while it wrote', [user('Go'), answer, user('[Request interrupted by user]')]],
  ['Claude Code, during a tool', [user('[Request interrupted by user for tool use]')]],
  ['ChatGPT and Antigravity', [answer, { type: 'system', level: 'info', content: 'Interrupted by user' }]],
])('reads the stop in the rows of %s', (_engine, rows) => {
  expect(lastTurnStopped(rows)).toBe(true)
})

it('a turn after the stop, a stopped agent and the words in a message are no stop of this turn', () => {
  expect(lastTurnStopped([user('[Request interrupted by user]'), user('Go on')])).toBe(false)
  expect(lastTurnStopped([user('[Request interrupted by user]'), answer])).toBe(false)
  expect(lastTurnStopped([{ ...user('[Request interrupted by user]'), isSidechain: true }])).toBe(false)
  expect(lastTurnStopped([user('What does "[Request interrupted by user]" mean?')])).toBe(false)
  expect(lastTurnStopped([])).toBe(false)
})
