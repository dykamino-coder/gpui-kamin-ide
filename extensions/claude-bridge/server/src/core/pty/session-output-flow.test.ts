// A chat console's CLI waits while its client has not drawn what was sent —
// the same flow as the admin console, for every engine's session PTY.
import 'reflect-metadata'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ImageProgress } from './image-progress'
import { attachOutputDebounce } from './session-io'
import { detachSession, reattachSession, sessions } from './session-core'
import { sleepAction } from './session-ws-policy'
import { OUTPUT_FLOW_HIGH, OUTPUT_FLOW_LOW } from '../server/terminal-output-flow'
import type { PtySession } from '../types/pty'

let emit: (data: string) => void
let session: PtySession
let ws: { readyState: number; bufferedAmount: number; send: ReturnType<typeof vi.fn> }
let pty: { pause: ReturnType<typeof vi.fn>; resume: ReturnType<typeof vi.fn> }

const frames = (socket = ws) =>
  socket.send.mock.calls.map(([raw]) => JSON.parse(raw)).filter((m) => m.type === 'session:output')

/** Push `chars` characters of output through the debounce in sendable batches. */
function produce(chars: number): void {
  const chunk = 'x'.repeat(64 * 1024)
  for (let left = chars; left > 0; left -= chunk.length) {
    emit(left >= chunk.length ? chunk : chunk.slice(0, left))
    vi.advanceTimersByTime(32)
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  ws = { readyState: 1, bufferedAmount: 0, send: vi.fn() }
  pty = { pause: vi.fn(), resume: vi.fn() }
  session = {
    id: 'flow',
    ws,
    state: 'running',
    createdAt: new Date(),
    lastActivityAt: new Date(),
    outputBuffer: [],
    outputBufferBytes: 0,
    pty: {
      ...pty,
      onData: (cb: typeof emit) => {
        emit = cb
        return { dispose: vi.fn() }
      },
      resize: vi.fn(),
      kill: vi.fn(),
      cols: 120,
      rows: 40,
    },
    pendingElicitations: new Map(),
    childSessions: [],
    settingsDir: '',
    cliConversationId: null,
  } as unknown as PtySession
  pty = session.pty as unknown as typeof pty
  sessions.set(session.id, session)
  attachOutputDebounce(session)
})
afterEach(() => {
  sessions.clear()
  vi.clearAllTimers()
  vi.useRealTimers()
})

it('stamps every console frame with the characters sent on this connection so far', () => {
  emit('hello')
  vi.advanceTimersByTime(8)
  emit(' world!')
  vi.advanceTimersByTime(8)
  expect(frames()).toEqual([
    { type: 'session:output', data: 'hello', total: 5 },
    { type: 'session:output', data: ' world!', total: 12 },
  ])
})

it('pauses the CLI while the client has not drawn what was sent and lets it run when it reports', () => {
  produce(1000)
  session.outputDebounce!.taken(1000)
  produce(OUTPUT_FLOW_HIGH + 1)
  expect(pty.pause).toHaveBeenCalledTimes(1)
  const sent = frames().at(-1)!.total
  session.outputDebounce!.taken(sent - OUTPUT_FLOW_LOW - 1)
  expect(pty.resume).not.toHaveBeenCalled()
  session.outputDebounce!.taken(sent - OUTPUT_FLOW_LOW)
  expect(pty.resume).toHaveBeenCalledTimes(1)
})

it('never pauses on sent output alone for a client that reports nothing', () => {
  produce(4 * OUTPUT_FLOW_HIGH)
  expect(pty.pause).not.toHaveBeenCalled()
})

it('replays the current image state when generation starts or ends while detached', () => {
  const progress = new ImageProgress()
  for (const active of [true, false]) {
    detachSession(session.id)
    progress.update(session, active)
    const fresh = { readyState: 1, bufferedAmount: 0, send: vi.fn() }
    reattachSession(session, fresh as never)
    const events = fresh.send.mock.calls.map(([raw]) => JSON.parse(raw)).filter((m) => m.type === 'streaming:entry')
    expect(events).toMatchObject([{ sessionId: 'flow', entry: { __imageGeneration: true, __streaming: active } }])
  }
})

it('starts a new count on a new connection and lets a paused CLI run', () => {
  produce(1000)
  session.outputDebounce!.taken(1)
  produce(OUTPUT_FLOW_HIGH + 1)
  expect(pty.pause).toHaveBeenCalledTimes(1)
  detachSession(session.id)
  expect(pty.resume).toHaveBeenCalledTimes(1)
  const fresh = { readyState: 1, bufferedAmount: 0, send: vi.fn() }
  reattachSession(session, fresh as never)
  emit('next')
  vi.advanceTimersByTime(32)
  expect(frames(fresh).at(-1)).toEqual({ type: 'session:output', data: 'next', total: 4 })
  // The new client has reported nothing yet: its socket alone decides.
  produce(OUTPUT_FLOW_HIGH + 1)
  expect(pty.pause).toHaveBeenCalledTimes(1)
})

it('a drawn report never wakes a sleeping chat', () => {
  expect(sleepAction('session:drawn')).toBe('ignore')
})

it('pauses the CLI while held output grows, and loses none of it', () => {
  session.outputDebounce!.hold(true)
  produce(OUTPUT_FLOW_HIGH)
  expect(pty.pause).not.toHaveBeenCalled()
  produce(1)
  expect(pty.pause).toHaveBeenCalledOnce()
  produce(64 * 1024) // read before the pause took effect
  expect(pty.pause).toHaveBeenCalledOnce()
  expect(frames()).toEqual([])
  session.outputDebounce!.hold(false)
  expect(pty.resume).toHaveBeenCalledOnce()
  expect(frames().reduce((sum, frame) => sum + frame.data.length, 0)).toBe(OUTPUT_FLOW_HIGH + 1 + 64 * 1024)
})

it('a CLI paused for held output runs again when that output is dropped', () => {
  session.outputDebounce!.hold(true)
  produce(OUTPUT_FLOW_HIGH + 1)
  session.outputDebounce!.dispose()
  expect(pty.resume).toHaveBeenCalledOnce()
  expect(frames()).toEqual([])
})
