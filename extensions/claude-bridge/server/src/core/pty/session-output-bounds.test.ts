// Synthetic AB-04 regression: no server, PTY process or network is started.
import 'reflect-metadata'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { attachOutputDebounce, sendToClient } from './session-io'
import { detachSession, reattachSession, finalizeSessionTeardown, destroySession, sessions } from './session-core'
import type { PtySession } from '../types/pty'
let emit: (data: string) => void
let session: PtySession
let ws: { readyState: number; bufferedAmount: number; send: ReturnType<typeof vi.fn> }
beforeEach(() => {
  vi.useFakeTimers()
  ws = { readyState: 1, bufferedAmount: 0, send: vi.fn() }
  session = {
    id: 'bounds',
    ws,
    state: 'running',
    createdAt: new Date(),
    lastActivityAt: new Date(),
    outputBuffer: [],
    outputBufferBytes: 0,
    pty: {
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
  sessions.set(session.id, session)
  attachOutputDebounce(session)
})
afterEach(() => {
  sessions.clear()
  vi.clearAllTimers()
  vi.useRealTimers()
})
it('does not replay 20 MiB of detached output from the private debounce buffer', () => {
  ws.readyState = 3
  const chunk = 'x'.repeat(4095) + '\n'
  for (let i = 0; i < 5120; i++) {
    emit(chunk)
    vi.advanceTimersByTime(8)
  }
  expect(session.outputBufferBytes).toBeLessThan(650_000)
  expect(vi.getTimerCount()).toBe(0)
  ws.readyState = 1
  emit('new')
  vi.advanceTimersByTime(32)
  const bytes = ws.send.mock.calls.reduce((sum, [raw]) => sum + Buffer.byteLength(raw), 0)
  expect(bytes).toBeLessThan(100_000)
  expect(ws.send).toHaveBeenCalledExactlyOnceWith(
    JSON.stringify({ type: 'session:output', data: 'new', total: 3 }),
    {
      compress: false,
    },
    expect.any(Function),
  )
})
it('ignores the plain Claude startup title without masking real work or announcing a false stop', () => {
  const activity = () => ws.send.mock.calls.map(([raw]) => JSON.parse(raw)).filter((f) => f.type === 'session:activity')
  emit('\x1b]0;Claude Code\x07')
  expect(activity()).toEqual([])
  emit('\x1b]2;⠂ Claude Code\x1b\\')
  emit('\x1b]0;Claude Code\x07')
  emit('\x1b]0;✳ Claude Code\x07')
  expect(activity().map((frame) => frame.isWorking)).toEqual([true, false])
})
it('bounds a synchronous output burst even before timers can run', () => {
  const chunk = 'я'.repeat(4095) + '😀'
  for (let i = 0; i < 512; i++) emit(chunk)
  vi.advanceTimersByTime(32)
  expect(ws.send.mock.calls.every(([raw]) => Buffer.byteLength(raw) < 100_000)).toBe(true)
  expect(ws.send.mock.calls.map(([raw]) => JSON.parse(raw).data).join('')).toBe(chunk.repeat(512))
})
it('preserves normal debounce order', () => {
  emit('hello')
  emit(' world')
  vi.advanceTimersByTime(8)
  expect(ws.send).toHaveBeenCalledExactlyOnceWith(
    JSON.stringify({ type: 'session:output', data: 'hello world', total: 11 }),
    {
      compress: false,
    },
    expect.any(Function),
  )
})
it('clears pending debounce on detach and uses ring replay plus resize on reattach', () => {
  emit('before detach')
  detachSession(session.id)
  emit('while detached')
  const fresh = { ...ws, send: vi.fn() }
  reattachSession(session, fresh as never)
  vi.advanceTimersByTime(32)
  const output = fresh.send.mock.calls.map(([raw]) => JSON.parse(raw)).filter((m) => m.type === 'session:output')
  expect(output).toEqual([{ type: 'session:output', data: 'before detachwhile detached', screen: 'reconnect' }])
  expect(session.pty.resize).toHaveBeenCalledWith(119, 40)
})
it('cancels output timers and callbacks on teardown', () => {
  emit('pending')
  finalizeSessionTeardown(session.id, 'pty-exit', 0)
  ws.send.mockClear()
  expect(vi.getTimerCount()).toBe(0)
  emit('late callback')
  vi.advanceTimersByTime(32)
  expect(ws.send).not.toHaveBeenCalled()
})
it('includes the UTF-8 serialized new frame in the outbound budget', () => {
  ws.bufferedAmount = 16 * 1024 * 1024 - 100
  expect(sendToClient(ws as never, { type: 'session:output', data: 'я'.repeat(100) })).toBe(false)
  expect(ws.send).not.toHaveBeenCalled()
})

it('stops output immediately when the teardown grace window opens', () => {
  emit('pending')
  destroySession(session.id)
  expect(ws.send).toHaveBeenCalledWith(
    JSON.stringify({ type: 'session:closing', sessionId: session.id }),
    {
      compress: true,
    },
    expect.any(Function),
  )
  ws.send.mockClear()
  emit('late output during CLI exit')
  vi.advanceTimersByTime(32)
  expect(ws.send).not.toHaveBeenCalled()
})

it('replays the console exactly as the CLI wrote it, whatever its chunk boundaries', () => {
  // A TUI writes mid-line chunks; the reattach replay must not add a line break
  // between them (ChatGPT's console already joined them; Claude and Antigravity
  // consoles got a newline at every boundary).
  for (const chunk of ['\x1b[2J\x1b[Hab', 'cd\r\nef', '', 'gh\n', 'ij']) emit(chunk)
  const fresh = { ...ws, send: vi.fn() }
  detachSession(session.id)
  reattachSession(session, fresh as never)
  const output = fresh.send.mock.calls.map(([raw]) => JSON.parse(raw)).filter((m) => m.type === 'session:output')
  expect(output).toEqual([{ type: 'session:output', data: '\x1b[2J\x1b[Habcd\r\nefgh\nij', screen: 'reconnect' }])
})

it('bounds a console that writes without line breaks', () => {
  const chunk = '\x1b[H' + 'x'.repeat(4093)
  for (let i = 0; i < 512; i++) emit(chunk)
  expect(session.outputBufferBytes).toBeLessThan(650_000)
  expect(session.outputBuffer.join('\n').endsWith(chunk)).toBe(true)
})

// The console is held while agy is asked about a sign-in link. A full batch
// that could not be sent never made room: the loop did not end and the whole
// server stopped. On that code this test does not finish.
it('keeps output of any size while the console is held and sends it in frames after', () => {
  const output = Array.from({ length: 4000 }, (_, i) => `row ${i} 😀`).join('\n')
  emit('before ')
  session.outputDebounce!.hold(true)
  for (let i = 0; i < output.length; i += 5000) emit(output.slice(i, i + 5000))
  vi.advanceTimersByTime(1000)
  expect(ws.send).not.toHaveBeenCalled()
  expect(session.outputDebounce!.unsent()).toBe('before '.length + output.length)
  session.outputDebounce!.hold(false)
  emit(' after')
  vi.advanceTimersByTime(32)
  const frames = ws.send.mock.calls.map(([raw]) => JSON.parse(raw) as { data: string; total: number })
  expect(frames.map((frame) => frame.data).join('')).toBe(`before ${output} after`)
  expect(Math.max(...frames.map((frame) => frame.data.length))).toBeLessThanOrEqual(8192)
  expect(frames.at(-1)!.total).toBe(`before ${output} after`.length)
})
