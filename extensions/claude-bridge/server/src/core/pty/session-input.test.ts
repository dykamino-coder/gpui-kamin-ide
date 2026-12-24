import 'reflect-metadata'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import {
  clearSessionInputState,
  setSessionPromptReady,
  submitCoordinatedText,
  writeCoordinatedInput,
} from './session-input-coordinator'

// The CLI ends while a message is being typed into it and others wait.

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

function cli() {
  const session = {
    id: 'input',
    engine: 'claude',
    state: 'running',
    pty: { write: vi.fn(), onData: () => ({ dispose: () => undefined }) },
  } as unknown as PtySession
  setSessionPromptReady(session, true)
  const outcome: string[] = []
  const send = (text: string) => submitCoordinatedText(session, text, (sent) => outcome.push(`${text}: ${sent}`))
  return { session, send, outcome, write: vi.mocked(session.pty.write) }
}

it('tells every waiting sender when the CLI exits during a message', () => {
  const { session, send, outcome } = cli()
  for (const text of ['first', 'second', 'third']) send(text)
  session.state = 'exited'
  vi.advanceTimersByTime(3000)
  expect(outcome).toEqual(['first: false'])
  clearSessionInputState(session)
  expect(outcome).toEqual(['first: false', 'second: false', 'third: false'])
})

it('goes on after keys typed during a message find the CLI gone', () => {
  const { session, send, outcome, write } = cli()
  send('first')
  send('second')
  expect(writeCoordinatedInput(session, 'abc')).toBeUndefined()
  write.mockImplementation(() => {
    throw new Error('EIO')
  })
  expect(() => vi.advanceTimersByTime(3000)).not.toThrow()
  expect(outcome).toEqual(['first: false', 'second: false'])
})
