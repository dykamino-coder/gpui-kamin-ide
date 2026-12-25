// Подставной PTY: проверяем владельцев слушателей и отложенной работы без CLI.
import 'reflect-metadata'
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { attachOutputDebounce, attachStartupAutoResponder } from './session-io'
import { sessions, reattachSession, finalizeSessionTeardown } from './session-core'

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

it.each(['claude', 'codex', 'antigravity'])(
  'coalesces %s reconnect repaint work without repeated shrinking',
  (engine) => {
    const f = fixture()
    f.session.engine = engine
    for (let n = 0; n < 50; n++) reattachSession(f.session, f.socket() as never)
    expect(vi.getTimerCount()).toBe(1)
    expect(f.pty.resize.mock.calls).toEqual([[119, 40]])
    vi.advanceTimersByTime(150)
    expect(f.pty.resize.mock.calls).toEqual([
      [119, 40],
      [120, 40],
    ])
    expect(f.exits.size).toBe(0)
  },
)
it('cancels reconnect repaint on final teardown', () => {
  const f = fixture()
  sessions.set(f.session.id, f.session)
  attachOutputDebounce(f.session)
  reattachSession(f.session, f.socket() as never)
  finalizeSessionTeardown(f.session.id, 'pty-exit', 0)
  expect(vi.getTimerCount()).toBe(0)
  expect(f.exits.size).toBe(0)
  vi.advanceTimersByTime(150)
  expect(f.pty.resize.mock.calls).toEqual([[119, 40]])
})
it('does not resize a replacement PTY through an old repaint callback', () => {
  const f = fixture(),
    replacement = fixture()
  reattachSession(f.session, f.socket() as never)
  f.session.pty = replacement.pty
  vi.advanceTimersByTime(150)
  expect(replacement.pty.resize).not.toHaveBeenCalled()
  expect(f.exits.size).toBe(0)
})
it('preserves a terminal resize made while repaint is pending', () => {
  const f = fixture()
  reattachSession(f.session, f.socket() as never)
  f.pty.resize(90, 30)
  vi.advanceTimersByTime(150)
  expect([f.pty.cols, f.pty.rows]).toEqual([90, 30])
})

it('releases startup and repaint together on PTY exit', () => {
  const f = fixture()
  attachStartupAutoResponder(f.session)
  reattachSession(f.session, f.socket() as never)
  expect(f.exits.size).toBe(1)
  f.exit()
  expect([f.data.size, f.exits.size, vi.getTimerCount()]).toEqual([0, 0, 0])
})

it('releases work when teardown precedes output subscription', () => {
  const f = fixture()
  sessions.set(f.session.id, f.session)
  attachStartupAutoResponder(f.session)
  f.emit('Enter to confirm')
  reattachSession(f.session, f.socket() as never)
  finalizeSessionTeardown(f.session.id, 'pty-exit', 0)
  expect([f.data.size, f.exits.size, vi.getTimerCount()]).toEqual([0, 0, 0])
})
