// Подставной PTY: проверяем владельцев слушателей и отложенной работы без CLI.
import 'reflect-metadata'
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { attachOutputDebounce, attachStartupAutoResponder } from './session-io'
import { sessions, finalizeSessionTeardown } from './session-core'

function fixture() {
  const data = new Set<(data: string) => void>()
  const exits = new Set<() => void>()
  const socket = () =>
    Object.assign(new EventEmitter(), { readyState: 1, bufferedAmount: 0, send: vi.fn(), _socket: new EventEmitter() })
  const pty = {
    cols: 120,
    rows: 40,
    write: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    resize: vi.fn(function (cols: number, rows: number) {
      pty.cols = cols
      pty.rows = rows
    }),
    onData(cb: (data: string) => void) {
      data.add(cb)
      return {
        dispose() {
          data.delete(cb)
        },
      }
    },
    onExit(cb: () => void) {
      exits.add(cb)
      return {
        dispose() {
          exits.delete(cb)
        },
      }
    },
  }
  const session: any = {
    id: 'work-test',
    pty,
    state: 'running',
    engine: 'claude',
    ws: socket(),
    createdAt: new Date(),
    lastActivityAt: new Date(),
    outputBuffer: [],
    outputBufferBytes: 0,
    pendingElicitations: new Map(),
    childSessions: [],
    settingsDir: '',
    cliConversationId: null,
  }
  return {
    session,
    pty,
    socket,
    data,
    exits,
    emit(text: string) {
      for (const cb of [...data]) cb(text)
    },
    exit() {
      session.state = 'exited'
      for (const cb of [...exits]) cb()
    },
  }
}
beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  sessions.clear()
  vi.clearAllTimers()
  vi.useRealTimers()
})

it('releases the startup data listener at its deadline', () => {
  const f = fixture()
  attachStartupAutoResponder(f.session)
  vi.advanceTimersByTime(30_000)
  expect(f.data.size).toBe(0)
  expect(f.exits.size).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})
it.each(['\n> ', '\n❯ ', 'Enter to confirm\n> '])(
  'ends startup before responding to a completed prompt %j',
  (prompt) => {
    const f = fixture()
    attachStartupAutoResponder(f.session)
    f.emit(prompt)
    expect(f.data.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(500)
    expect(f.pty.write).not.toHaveBeenCalled()
  },
)
it('cancels queued startup input when the PTY exits', () => {
  const f = fixture()
  attachStartupAutoResponder(f.session)
  f.emit('Enter to confirm')
  f.exit()
  expect(f.data.size).toBe(0)
  expect(f.exits.size).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})
it('releases startup work when output ownership ends without PTY exit', () => {
  const f = fixture()
  attachStartupAutoResponder(f.session)
  attachOutputDebounce(f.session)
  f.emit('Enter to confirm')
  f.session.outputDebounce.dispose()
  expect(f.data.size).toBe(0)
  expect(f.exits.size).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})
it('replaces startup ownership once on the same PTY', () => {
  const f = fixture()
  for (let n = 0; n < 50; n++) attachStartupAutoResponder(f.session)
  expect(f.data.size).toBe(1)
  expect(vi.getTimerCount()).toBe(1)
  f.emit('\n> ')
  expect(f.exits.size).toBe(0)
})
it.each(['Enter to confirm', 'Use high effort', 'Use medium effort'])('still answers startup %j once', (prompt) => {
  const f = fixture()
  attachStartupAutoResponder(f.session)
  f.emit(prompt.slice(0, 5))
  f.emit(prompt.slice(5))
  vi.advanceTimersByTime(199)
  expect(f.pty.write).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(f.pty.write.mock.calls).toEqual([['\r']])
  f.emit('\n> ')
  expect([f.data.size, f.exits.size, vi.getTimerCount()]).toEqual([0, 0, 0])
})

it('finishes the third response before releasing startup ownership', () => {
  const f = fixture()
  attachStartupAutoResponder(f.session)
  for (let n = 0; n < 4; n++) {
    f.emit('Enter to confirm')
    vi.advanceTimersByTime(200)
  }
  expect(f.pty.write.mock.calls).toEqual([['\r'], ['\r'], ['\r']])
  expect([f.data.size, f.exits.size, vi.getTimerCount()]).toEqual([0, 0, 0])
})

it('cancels a pending answer when the main prompt arrives in a later chunk', () => {
  const f = fixture()
  attachStartupAutoResponder(f.session)
  f.emit('Enter to confirm')
  f.emit('\n> ')
  vi.advanceTimersByTime(200)
  expect(f.pty.write).not.toHaveBeenCalled()
  expect([f.data.size, f.exits.size, vi.getTimerCount()]).toEqual([0, 0, 0])
})

it('does not send old startup input into a replacement PTY', () => {
  const f = fixture(),
    replacement = fixture()
  attachStartupAutoResponder(f.session)
  f.emit('Enter to confirm')
  f.session.pty = replacement.pty
  vi.advanceTimersByTime(200)
  expect(replacement.pty.write).not.toHaveBeenCalled()
  expect([f.data.size, f.exits.size, vi.getTimerCount()]).toEqual([0, 0, 0])
})

it('releases work when teardown precedes output subscription', () => {
  const f = fixture()
  sessions.set(f.session.id, f.session)
  attachStartupAutoResponder(f.session)
  f.emit('Enter to confirm')
  finalizeSessionTeardown(f.session.id, 'pty-exit', 0)
  expect([f.data.size, f.exits.size, vi.getTimerCount()]).toEqual([0, 0, 0])
})
