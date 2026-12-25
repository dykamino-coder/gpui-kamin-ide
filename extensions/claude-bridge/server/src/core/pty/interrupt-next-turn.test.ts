// "Interrupt and send" while the CLI already holds an earlier message: the
// interrupted CLI runs that one first, and the asked-for message must go into
// its turn instead of waiting for the whole of it.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import type { CliModTransport } from './cli-mod-transport'
import { SessionCliControl } from './session-cli-control'
import { clearSessionInputState } from './session-input-coordinator'

interface Row {
  type: string
  id?: string
  state?: string
  warning?: string
  actions?: string[]
}

let session: PtySession
beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  clearSessionInputState(session)
  vi.clearAllTimers()
  vi.useRealTimers()
})

function chat() {
  const frames: Row[] = []
  session = {
    id: 's',
    engine: 'claude',
    state: 'running',
    pty: { write() {}, onData: () => ({ dispose() {} }) },
    ws: { readyState: 1, bufferedAmount: 0, send: (frame: string) => frames.push(JSON.parse(frame)) },
  } as unknown as PtySession
  const steer = vi.fn((_text: string, accepted: () => void) => (accepted(), true))
  const mod = {
    holdsWhileBusy: true,
    healthy: () => true,
    submit: vi.fn(() => true),
    steer,
    withdrawSubmission: () => false,
    abort: vi.fn(() => true),
  } as unknown as CliModTransport
  const control = new SessionCliControl(session, mod)
  mod.onTurn(null)
  control.nativeStatus('idle')
  mod.onTurn('first')
  const stored = (text: string) =>
    control.transcript([
      {
        type: 'user',
        uuid: text,
        timestamp: new Date().toISOString(),
        message: { role: 'user', content: text },
      } as never,
    ])
  return {
    control,
    mod,
    stored,
    steered: () => steer.mock.calls.map(([text]) => text),
    row: (id: string) => frames.findLast((frame) => frame.type === 'session:submission' && frame.id === id),
  }
}

it('names the message ahead of it while the CLI has not taken that one yet', () => {
  const f = chat()
  f.control.submit('earlier', 'earlier')
  f.control.submit('later', 'later')
  expect(f.steered()).toEqual(['earlier'])
  expect(f.row('later')).toMatchObject({ state: 'queued', actions: ['cancel', 'interrupt'] })
  expect(f.row('later')?.warning).toMatch(/earlier message/)
  f.stored('earlier')
  expect(f.steered()).toEqual(['earlier', 'later'])
})

it('goes into the turn that starts with the message the CLI already held', () => {
  const f = chat()
  f.control.submit('earlier', 'earlier')
  f.control.submit('later', 'later')
  f.control.action('later', 'interrupt')
  f.mod.onTurn(null)
  f.mod.onTurn('second')
  f.stored('earlier')
  expect(f.steered()).toEqual(['earlier', 'later'])
  expect(f.row('later')).toMatchObject({ state: 'sending' })
})
