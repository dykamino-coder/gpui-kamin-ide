// Подставной PTY: проверяем владельцев слушателей и отложенной работы без CLI.
import 'reflect-metadata'
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { sessions } from './session-core'

export function fixture() {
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
  const session = {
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
  } as unknown as PtySession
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
