// What the journal says about a chat that cannot take a message yet.
import { beforeEach, expect, it, vi } from 'vitest'
const journal = vi.hoisted(() => vi.fn())
vi.mock('../logging/lifecycle', () => ({ lifecycleLog: journal }))

import { ChatReadiness, type ReadinessFacts } from './chat-readiness'

const idle: ReadinessFacts = {
  turnOpen: false,
  terminal: 'idle',
  screen: 'composer',
  hasMod: true,
  startRefused: false,
}
let clock = 0
const lines = () => journal.mock.calls.map(([, fields]) => ({ ...fields, sessionId: undefined }))
beforeEach(() => {
  journal.mockReset()
  clock = 0
})

it('one line for each change of what holds the chat, with how long the state before lasted', () => {
  const chat = new ChatReadiness(() => clock)
  const read = (facts: Partial<ReadinessFacts>) => chat.read('chat', { ...idle, ...facts })
  read({})
  read({ terminal: 'done' })
  clock = 100
  read({ turnOpen: true, terminal: 'working' })
  read({ turnOpen: true, terminal: 'working' })
  clock = 5100
  // The turn is over; the terminal still says that it works.
  expect(read({ terminal: 'working' })).toEqual({ isWorking: true, waiting: false, promptReady: false })
  clock = 55_100
  read({})
  expect(journal.mock.calls.every(([event, { sessionId }]) => event === 'chat_readiness' && sessionId === 'chat')).toBe(
    true,
  )
  expect(lines()).toEqual([
    { ready: true, turnOpen: false, lastedMs: undefined },
    { ready: false, turnOpen: true, terminal: 'working', lastedMs: 100 },
    { ready: false, turnOpen: false, terminal: 'working', lastedMs: 5000 },
    { ready: true, turnOpen: false, lastedMs: 50_000 },
  ])
})

it.each([
  [{ screen: 'panel' }, { isWorking: false, waiting: false }, { screen: 'panel' }],
  [{ screen: 'busy' }, { isWorking: false, waiting: false }, { screen: 'busy' }],
  [{ terminal: 'blocked' }, { isWorking: false, waiting: true }, { terminal: 'blocked' }],
  [{ terminal: 'blocked', hasMod: false }, { isWorking: true, waiting: true }, { terminal: 'blocked' }],
  [
    { terminal: 'blocked', startRefused: true },
    { isWorking: false, waiting: false },
    { terminal: 'blocked', startRefused: true },
  ],
] as [Partial<ReadinessFacts>, object, object][])('%j holds the chat and is named', (facts, state, holds) => {
  expect(new ChatReadiness().read('chat', { ...idle, ...facts })).toEqual({ ...state, promptReady: false })
  expect(lines()).toEqual([{ ready: false, turnOpen: false, ...holds, lastedMs: undefined }])
})
