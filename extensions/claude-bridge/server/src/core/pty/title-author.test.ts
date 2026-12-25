import { expect, it } from 'vitest'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { PtySession } from '../types/pty'
import { SessionMeta } from '../stats/sweep-session-meta'
import { acceptSessionTitle } from './session-title'
import { recordTitle, terminalTitle } from './title-author'

const user = (content: string, origin?: object) => ({ type: 'user', message: { role: 'user', content }, origin })
const bridge = (text: string) => user(text, { kind: 'plugin', name: 'kamin-bridge', asUser: true })
const teammate = user(
  'Another Claude session sent a message:\n<teammate-message teammate_id="one" color="blue">\nDONE\n</teammate-message>',
)
const named = (aiTitle: string) => ({ type: 'ai-title', aiTitle })
const answer = { type: 'assistant', message: { content: [{ type: 'text', text: 'ok' }] } }
const toolResult = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', content: 'x' }] } }

const newSession = () => ({ engine: 'claude', tokenId: 'owner', sessionTitle: null }) as unknown as PtySession
function read(session: PtySession, ...rows: object[]) {
  for (const row of rows) {
    const found = recordTitle(session, row as JsonlEntry)
    if (found && found.source !== 'refused') acceptSessionTitle(session, found.title, found.source)
  }
  return session.sessionTitle
}
function show(session: PtySession, raw: string) {
  const title = terminalTitle(session, raw)
  if (title) acceptSessionTitle(session, title, 'osc')
  return session.sessionTitle
}

it("a chat with teammates keeps the person's name for it, in the record and in the terminal title", () => {
  const session = newSession()
  read(session, bridge('Compare the two parsers'), answer, toolResult, teammate)
  // The terminal title comes before the record is read.
  expect(show(session, '✳ Teammate idle notification')).toBe('Compare the two parsers')
  expect(read(session, named('Teammate idle notification'))).toBe('Compare the two parsers')
  // The CLI shows the same name at every later turn.
  read(session, bridge('And the third one?'), answer)
  expect(show(session, '⠂ Teammate idle notification')).toBe('Compare the two parsers')
  expect(read(session, { type: 'custom-title', customTitle: 'Parsers' })).toBe('Parsers')
})

it('the name made of a prompt typed in the console stays the name, also when a teammate wrote meanwhile', () => {
  const session = newSession()
  read(session, user('Compare the two parsers', { kind: 'human' }), teammate)
  expect(read(session, named('Parser comparison'))).toBe('Parser comparison')
  expect(show(session, '✳ Parser comparison')).toBe('Parser comparison')
})

it("an engine's name that follows the person's prompt is taken, whatever the teammates wrote before", () => {
  const session = newSession()
  read(session, bridge('First'), teammate, named('Teammate says done'))
  expect(read(session, user('Second question'), named('A real topic'))).toBe('A real topic')
  expect(show(session, '✳ Teammate says done')).toBe('A real topic')
})

it('a name refused by an earlier reading of a long chat is known when the CLI shows it again', () => {
  const session = newSession()
  acceptSessionTitle(session, 'Compare the two parsers', 'prompt')
  expect(recordTitle(session, named('Teammate idle notification') as unknown as JsonlEntry, true)?.source).toBe(
    'refused',
  )
  expect(show(session, '✳ Teammate idle notification')).toBe('Compare the two parsers')
})

it('the session list names the chat by the same rule, also when a sweep ends between the two records', () => {
  const state = { conversations: {} } as ConstructorParameters<typeof SessionMeta>[0]
  const title = (...rows: object[]) => {
    const meta = new SessionMeta(state)
    for (const row of rows) meta.takeTitle(row)
    return (meta as unknown as { title: string | null }).title
  }
  expect(title(bridge('Compare the two parsers'), teammate)).toBeNull()
  expect(title(named('Teammate idle notification'))).toBeNull()
  expect(title(bridge('Next'), named('Parser comparison'))).toBe('Parser comparison')
})
