// A page that appears while its chat's connection stays gets the console the
// chat printed before: whole, once, and continued by the live output.
import 'reflect-metadata'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { VirtualPty } from '../codex/virtual-pty'
import { replayConsole } from './console-replay'
import { reattachSession, sessions } from './session-core'
import { attachOutputDebounce } from './session-io'
import { handleSessionConsoleRequest } from './session-ws-input-handlers'
import type { PtySession } from '../types/pty'

type Sent = { type: string; data: string; total?: number; screen?: string }
let session: PtySession
let sent: Sent[]
let pty: VirtualPty
const socket = () =>
  ({
    readyState: 1,
    bufferedAmount: 0,
    send: (raw: string) => sent.push(JSON.parse(raw)),
  }) as unknown as PtySession['ws']
const output = () => sent.filter((frame) => frame.type === 'session:output')
/** What a page draws from these frames: a screen replaces, the rest continues. */
const drawn = (frames: Sent[]) => frames.reduce((text, frame) => (frame.screen ? frame.data : text + frame.data), '')

beforeEach(() => {
  vi.useFakeTimers()
  sent = []
  // ChatGPT's console: a log that no size change repaints.
  pty = new VirtualPty({ interrupt() {}, stop: async () => 0 })
  session = {
    id: 'console',
    ws: socket(),
    state: 'running',
    createdAt: new Date(),
    lastActivityAt: new Date(),
    outputBuffer: [],
    outputBufferBytes: 0,
    pty: pty.asPty(),
    pendingElicitations: new Map(),
    childSessions: [],
    settingsDir: '',
    cliConversationId: null,
  } as unknown as PtySession
  sessions.set(session.id, session)
  attachOutputDebounce(session)
})
afterEach(() => {
  session.outputDebounce?.dispose()
  sessions.clear()
  vi.clearAllTimers()
  vi.useRealTimers()
})

it('gives the text printed before the page appeared, marked as the whole console', () => {
  pty.emit('one\r\ntwo\r\n')
  vi.advanceTimersByTime(50)
  sent = []
  replayConsole(session, 'asked')
  expect(output()).toEqual([{ type: 'session:output', data: 'one\r\ntwo\r\n', screen: 'asked' }])
})

it('leaves output still waiting to be sent to the live frame that carries it', () => {
  pty.emit('sent ')
  vi.advanceTimersByTime(50)
  pty.emit('waiting\nin two lines')
  sent = []
  replayConsole(session, 'asked')
  vi.advanceTimersByTime(50)
  expect(output().map((frame) => [frame.data, frame.screen])).toEqual([
    ['sent ', 'asked'],
    ['waiting\nin two lines', undefined],
  ])
  expect(drawn(output())).toBe('sent waiting\nin two lines')
})

it('does not show output held back from the client, and lets it follow once released', () => {
  pty.emit('shown ')
  vi.advanceTimersByTime(50)
  session.outputDebounce!.hold(true)
  pty.emit('a sign-in link')
  vi.advanceTimersByTime(50)
  sent = []
  replayConsole(session, 'asked')
  expect(drawn(output())).toBe('shown ')
  session.outputDebounce!.hold(false)
  expect(drawn(output())).toBe('shown a sign-in link')
})

it('keeps the count of the connection, so a CLI waiting for the views is not confused', () => {
  pty.emit('12345')
  vi.advanceTimersByTime(50)
  replayConsole(session, 'asked')
  pty.emit('678')
  vi.advanceTimersByTime(50)
  expect(output().at(-1)).toEqual({ type: 'session:output', data: '678', total: 8 })
})

it('answers an empty console too: the page then knows it has all of it', () => {
  replayConsole(session, 'asked')
  expect(output()).toEqual([{ type: 'session:output', data: '', screen: 'asked' }])
})

it('a new connection gets the console for every page, including output it was not sent', () => {
  pty.emit('before ')
  vi.advanceTimersByTime(50)
  pty.emit('unsent')
  sent = []
  reattachSession(session, socket())
  vi.advanceTimersByTime(50)
  expect(output()).toEqual([{ type: 'session:output', data: 'before unsent', screen: 'reconnect' }])
})

it('answers the client that holds the chat, and not a socket it was taken from', async () => {
  pty.emit('text')
  vi.advanceTimersByTime(50)
  sent = []
  const request = (ws: unknown) =>
    handleSessionConsoleRequest({
      ws,
      authenticatedSessionId: session.id,
      sessionWsMap: new Map([[session.id, session.ws]]),
    } as never)
  await request(socket())
  expect(output()).toEqual([])
  await request(session.ws)
  expect(output()).toEqual([{ type: 'session:output', data: 'text', screen: 'asked' }])
})
