import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import type { SynthAssistantEntry } from '../proxy/entry-synthesizer'
import type { CliModTransport } from './cli-mod-transport'
import { SessionCliControl } from './session-cli-control'

interface Frame {
  type: string
  id?: string
  state?: string
  committed?: boolean
  localResponse?: string
  waiting?: boolean
}

let control: SessionCliControl
let frames: Frame[]
let write: ReturnType<typeof vi.fn>
let mod: CliModTransport

beforeEach(() => {
  vi.useFakeTimers()
  frames = []
  write = vi.fn()
  const session = {
    id: 'side',
    engine: 'claude',
    state: 'running',
    pty: { write, onData: () => ({ dispose() {} }) },
    ws: { readyState: 1, bufferedAmount: 0, send: (raw: string) => frames.push(JSON.parse(raw)) },
  } as unknown as PtySession
  mod = {
    holdsWhileBusy: true,
    healthy: () => true,
    whenEmpty: () => {},
    // The CLI takes every message at once.
    submit: vi.fn((_text: string, _fallback: unknown, _id: string, taken: () => void) => (taken(), true)),
    withdrawSubmission: () => true,
    abort: () => true,
    onTurn: () => {},
    onUnavailable: () => {},
    onUncertain: () => {},
  } as unknown as CliModTransport
  control = new SessionCliControl(session, mod)
  mod.onTurn(null)
  mod.onInputState('ready')
})
afterEach(() => {
  control.close()
  vi.useRealTimers()
})

const row = () => frames.filter((frame) => frame.id === 'q').at(-1)
const waiting = () => frames.filter((frame) => frame.type === 'session:activity').at(-1)?.waiting
const said = (text: string, streaming = false) =>
  ({ __streaming: streaming, message: { content: [{ type: 'text', text }] } }) as unknown as SynthAssistantEntry
function ask(text = '/btw what is this') {
  control.submit(text, 'q')
  mod.onInputState('dialog')
}

it('the question stays in the chat with its answer, and the panel closes with the end of the answer', () => {
  ask()
  expect(row()).toMatchObject({ state: 'sending', localResponse: '' })
  expect(waiting()).toBe(false)
  const answer = control.dialog.side.answer('what is this')!
  answer(said('A te', true))
  expect(row()).toMatchObject({ state: 'sending', localResponse: 'A te' })
  expect(write).not.toHaveBeenCalled()
  answer(said('A test'))
  expect(row()).toMatchObject({ state: 'read', committed: true, localResponse: 'A test' })
  expect(write.mock.calls).toEqual([['\x1b']])
  mod.onInputState('ready')
  control.submit('the next one', 'next')
  expect(mod.submit).toHaveBeenLastCalledWith('the next one', ...Array(6).fill(expect.anything()))
  // A page that comes back is told the same.
  control.replay()
  expect(row()).toMatchObject({ state: 'read', localResponse: 'A test' })
})

it('a panel over a running turn is closed when the turn has ended: until then it may be a question of the turn', () => {
  mod.onTurn('turn')
  control.dialog.side.begin({ id: 'q', userText: '/btw what is this', createdAt: 1 })
  mod.onInputState('dialog')
  control.dialog.side.answer('what is this')!(said('A test'))
  expect(write).not.toHaveBeenCalled()
  mod.onTurn(null)
  expect(write.mock.calls).toEqual([['\x1b']])
})

it('a panel that the person uses in the console is left alone', () => {
  ask()
  const answer = control.dialog.side.answer('what is this')!
  control.rawInput('c')
  answer(said('A test'))
  expect(write).not.toHaveBeenCalled()
  expect(waiting()).toBe(true)
})

it('without an answer here the chat says where it is, and waits for the person', () => {
  ask()
  vi.advanceTimersByTime(10_000)
  expect(row()).toMatchObject({ state: 'read', localResponse: 'The answer is in the console.' })
  expect(waiting()).toBe(true)
  expect(write).not.toHaveBeenCalled()
})

it('an answer that ends after the chat was closed tells nothing about its CLI', () => {
  ask()
  const answer = control.dialog.side.answer('what is this')!
  control.close()
  const told = frames.filter((frame) => frame.type === 'session:activity').length
  answer(said('A te', true))
  answer(said(''))
  expect(row()).toMatchObject({ state: 'read' })
  expect(frames.filter((frame) => frame.type === 'session:activity')).toHaveLength(told)
})
it('takes no other question of the CLI, and no other command', () => {
  ask()
  expect(control.dialog.side.answer('Write a title')).toBeUndefined()
  mod.onInputState('ready')
  control.submit('/cost', 'cost')
  mod.onInputState('dialog')
  expect(frames.filter((frame) => frame.id === 'cost').at(-1)).not.toHaveProperty('localResponse')
  expect(write).not.toHaveBeenCalled()
  expect(waiting()).toBe(true)
})
