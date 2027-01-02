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
  localResponseTitle?: string
  waiting?: boolean
  warning?: string
  dialogEpoch?: string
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

const row = (id = 'q') => frames.filter((frame) => frame.id === id).at(-1)
const waiting = () => frames.filter((frame) => frame.type === 'session:activity').at(-1)?.waiting
/** Whether the chat was ever told that its CLI waits for the person. */
const everWaited = () => frames.some((frame) => frame.type === 'session:activity' && frame.waiting)
const said = (text: string, streaming = false) =>
  ({ __streaming: streaming, message: { content: [{ type: 'text', text }] } }) as unknown as SynthAssistantEntry
function ask(text = '/btw what is this', id = 'q') {
  control.submit(text, id)
  mod.onInputState('dialog')
}

it('the question stays in the chat with its answer, and the panel closes with the end of the answer', () => {
  ask()
  expect(row()).toMatchObject({ state: 'sending', localResponse: '' })
  expect(waiting()).toBe(false)
  const answer = control.dialog.side.answer(['what is this'])!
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
  control.dialog.side.answer(['what is this'])!(said('A test'))
  expect(write).not.toHaveBeenCalled()
  mod.onTurn(null)
  expect(write.mock.calls).toEqual([['\x1b']])
})

it('the panel is never told as a wait for the person: not while it closes, and not over a running turn', () => {
  ask()
  control.dialog.side.answer(['what is this'])!(said('A test'))
  // The CLI draws its panel a moment longer, and its turn goes on for as long as it takes.
  control.replay()
  vi.advanceTimersByTime(200)
  control.replay()
  mod.onInputState('ready')
  mod.onTurn('turn')
  control.submit('/btw and this', 'r')
  control.dialog.side.begin({ id: 'r', userText: '/btw and this', createdAt: 2 })
  mod.onInputState('dialog')
  control.dialog.side.answer(['and this'])!(said('More'))
  control.submit('after it', 'next')
  vi.advanceTimersByTime(60_000)
  control.replay()
  const next = frames.filter((frame) => frame.id === 'next')
  expect(next.at(-1)).toMatchObject({ state: 'queued' })
  expect(next.filter((frame) => frame.dialogEpoch || frame.warning?.includes('your action'))).toEqual([])
  mod.onTurn(null)
  mod.onInputState('ready')
  expect(everWaited()).toBe(false)
})

it('a panel that does not close is told of', () => {
  ask()
  control.dialog.side.answer(['what is this'])!(said('A test'))
  expect(everWaited()).toBe(false)
  vi.advanceTimersByTime(2_000)
  expect(waiting()).toBe(true)
  expect(write.mock.calls).toEqual([['\x1b']])
})

it('Stop ends a side question that has no answer yet', () => {
  ask()
  expect(control.closeIdleDialog()).toBe(true)
  expect(row()).toMatchObject({ state: 'read', localResponse: 'Stopped before the answer.' })
  mod.onInputState('ready')
  expect(everWaited()).toBe(false)
})

it('an answer that had begun keeps its words, and says that they are not all', () => {
  const begun = (words: string, id?: string) => {
    ask('/btw what is this', id)
    const answer = control.dialog.side.answer(['what is this'])!
    answer(said(words, true))
    return answer
  }
  const late = begun('Yes, but')
  control.closeIdleDialog()
  const stopped = {
    state: 'read',
    localResponse: 'Yes, but',
    localResponseTitle: 'Side question · stopped before the end',
  }
  expect(row()).toMatchObject(stopped)
  late(said('Yes, but not'))
  expect(row()).toMatchObject(stopped)
  mod.onInputState('ready')
  // The stream broke: the CLI asks again in the same panel.
  write.mockClear()
  const entry = said('Yes, if')
  entry.message.stop_reason = 'upstream-error'
  begun('Yes, if', 'broken')(entry)
  expect(row('broken')).toMatchObject({ state: 'sending', localResponse: 'Yes, if' })
  control.dialog.side.answer(['what is this'])!(said('Yes, if it rains'))
  expect(row('broken')).toMatchObject({ localResponse: 'Yes, if it rains', localResponseTitle: 'Side question' })
  mod.onInputState('ready')
  begun(
    'Yes, when',
    'lost',
  )(Object.assign(said('Yes, when'), { message: { ...entry.message, content: said('Yes, when').message.content } }))
  vi.advanceTimersByTime(30_000)
  expect(row('lost')).toMatchObject({
    state: 'read',
    localResponse: 'Yes, when',
    localResponseTitle: 'Side question · cut short',
  })
  mod.onInputState('ready')
  begun('Yes', 'whole')(said('Yes, it is'))
  expect(row('whole')).toMatchObject({ localResponse: 'Yes, it is', localResponseTitle: 'Side question' })
})

it('a panel that the person uses in the console is left alone', () => {
  ask()
  const answer = control.dialog.side.answer(['what is this'])!
  control.rawInput('c')
  answer(said('A test'))
  expect(row()).toMatchObject({ state: 'read', localResponse: 'Continued in the console.' })
  expect(write).not.toHaveBeenCalled()
  expect(waiting()).toBe(true)
})

it('without an answer Bridge closes its panel all the same: the chat asks nothing of the person, and goes on', () => {
  ask()
  control.submit('the next one', 'next')
  vi.advanceTimersByTime(30_000)
  expect(row()).toMatchObject({ state: 'read', localResponse: 'No answer came. Send the question again.' })
  expect(write.mock.calls).toEqual([['\x1b']])
  mod.onInputState('ready')
  expect(mod.submit).toHaveBeenLastCalledWith('the next one', ...Array(6).fill(expect.anything()))
  // Over a running turn it waits for the end of the turn.
  mod.onTurn('turn')
  control.dialog.side.begin({ id: 'r', userText: '/btw and this', createdAt: 2 })
  mod.onInputState('dialog')
  vi.advanceTimersByTime(60_000)
  expect(row('r')).toMatchObject({ state: 'read' })
  expect(write).toHaveBeenCalledTimes(1)
  mod.onTurn(null)
  expect(write).toHaveBeenCalledTimes(2)
  mod.onInputState('ready')
  expect(everWaited()).toBe(false)
})

it.each([
  [
    'beside stand-ins for the results of tools that run',
    ['<system-reminder>Side</system-reminder>\n\n', 'what is this'],
  ],
  ['after words of the CLI in the same text', ['You are a separate instance.\nThe question:\nwhat is this']],
  ['before a reminder', ['what is this\n<system-reminder>Later</system-reminder>']],
])('knows its question %s', (_, request) => {
  ask()
  expect(control.dialog.side.answer(request)).toBeTypeOf('function')
})
it('an answer that ends after the chat was closed tells nothing about its CLI', () => {
  ask()
  const answer = control.dialog.side.answer(['what is this'])!
  control.close()
  const told = frames.filter((frame) => frame.type === 'session:activity').length
  answer(said('A te', true))
  answer(said(''))
  expect(row()).toMatchObject({ state: 'read' })
  expect(frames.filter((frame) => frame.type === 'session:activity')).toHaveLength(told)
})
it('takes no other question of the CLI, and no other command', () => {
  ask()
  expect(control.dialog.side.answer(['Write a title'])).toBeUndefined()
  expect(control.dialog.side.answer(['Write a title for: what is this', 'and what is this'])).toBeUndefined()
  mod.onInputState('ready')
  control.submit('/cost', 'cost')
  mod.onInputState('dialog')
  expect(frames.filter((frame) => frame.id === 'cost').at(-1)).not.toHaveProperty('localResponse')
  expect(write).not.toHaveBeenCalled()
  expect(waiting()).toBe(true)
})
