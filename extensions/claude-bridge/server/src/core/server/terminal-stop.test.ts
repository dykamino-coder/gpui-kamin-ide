import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { connect, mocks } from './terminal-fixture.test-support'
import type { Server } from 'node:http'
import { attachTerminalWebSocket, cleanupTerminal, getTerminalSessionCount, TERMINAL_STOP_GRACE_MS } from './terminal'
import { IDLE_KILL_ESCALATE_MS } from '../pty/session-stop'
import { terminalStop } from './terminal-stop'

describe('a console whose browser left', () => {
  it('stays counted until its process really exits', async () => {
    const { ws, pty, process } = await connect('?engine=codex&command=interactive')
    vi.useFakeTimers()
    expect(getTerminalSessionCount()).toBe(1)
    ws.emit('close')
    expect(pty.kill).toHaveBeenCalledOnce()
    expect(getTerminalSessionCount()).toBe(1)
    process.emit('exit', { exitCode: 0 })
    expect(getTerminalSessionCount()).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('kills a process that ignores the stop request and reports one that survives even that', async () => {
    const { ws, pty, process } = await connect('?engine=codex&command=interactive')
    vi.useFakeTimers()
    ws.emit('close')
    ws.emit('close')
    vi.advanceTimersByTime(TERMINAL_STOP_GRACE_MS - 1)
    expect(pty.kill).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(1)
    expect(pty.kill).toHaveBeenCalledTimes(globalThis.process.platform === 'win32' ? 1 : 2)
    if (globalThis.process.platform !== 'win32') expect(pty.kill).toHaveBeenLastCalledWith('SIGKILL')
    vi.advanceTimersByTime(TERMINAL_STOP_GRACE_MS)
    expect(pty.kill).toHaveBeenCalledTimes(globalThis.process.platform === 'win32' ? 1 : 2)
    expect(getTerminalSessionCount()).toBe(1)
    process.emit('exit', { exitCode: 137 })
    expect(getTerminalSessionCount()).toBe(0)
    expect(mocks.release).toHaveBeenCalledOnce()
  })

  it.each([false, true])(
    'is asked to end once and gets a second when the server shuts down (closed: %s)',
    async (closed) => {
      const { ws, pty } = await connect('?engine=codex&command=interactive')
      vi.useFakeTimers()
      if (closed) ws.emit('close')
      cleanupTerminal()
      expect(getTerminalSessionCount()).toBe(0)
      vi.advanceTimersByTime(IDLE_KILL_ESCALATE_MS - 1)
      expect(pty.kill.mock.calls).toEqual([[]])
      vi.advanceTimersByTime(1)
      expect(pty.kill.mock.calls).toEqual(globalThis.process.platform === 'win32' ? [[]] : [[], ['SIGKILL']])
    },
  )
})

describe('terminal shutdown races', () => {
  it.each(['win32', 'linux'] as const)('never repeats forced termination on %s', (platform) => {
    vi.useFakeTimers()
    const kill = vi.fn()
    const stop = terminalStop({ pid: 123, kill }, platform)
    stop.disconnect()
    stop.disconnect()
    vi.advanceTimersByTime(TERMINAL_STOP_GRACE_MS)
    stop.shutdown()
    stop.shutdown()
    vi.advanceTimersByTime(TERMINAL_STOP_GRACE_MS)
    expect(vi.getTimerCount()).toBe(0)
    expect(kill.mock.calls).toEqual(platform === 'win32' ? [[]] : [[], ['SIGKILL']])
  })

  it('handles a synchronous exit without retaining a timer or a lease', async () => {
    const { ws, pty, process } = await connect('?engine=codex&command=interactive')
    vi.useFakeTimers()
    pty.kill.mockImplementation(() => process.emit('exit', { exitCode: 0 }))
    ws.emit('close')
    expect(getTerminalSessionCount()).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    expect(mocks.release).toHaveBeenCalledOnce()
  })

  it('ignores a late socket close and input after server shutdown', async () => {
    const { ws, pty, process } = await connect('?engine=codex&command=interactive')
    vi.useFakeTimers()
    cleanupTerminal()
    ws.emit('close')
    ws.emit('message', JSON.stringify({ type: 'input', data: 'late' }))
    expect(pty.kill.mock.calls).toEqual([[]])
    vi.runAllTimers()
    expect(pty.kill.mock.calls).toEqual(globalThis.process.platform === 'win32' ? [[]] : [[], ['SIGKILL']])
    expect(pty.write).not.toHaveBeenCalled()
    expect(getTerminalSessionCount()).toBe(0)
    expect(mocks.release).not.toHaveBeenCalled()
    process.emit('exit', { exitCode: 0 })
    expect(mocks.release).toHaveBeenCalledOnce()
  })

  it.each(['shutdown', 'error', 'close'])(
    'aborts a pending lease on %s without launching a terminal',
    async (event) => {
      const lease = Promise.withResolvers<typeof mocks.release>()
      mocks.acquire.mockReturnValueOnce(lease.promise)
      const ws = Object.assign(new EventEmitter(), { close: vi.fn(), send: vi.fn() })
      attachTerminalWebSocket(null as unknown as Server)
      mocks.route.emit('connection', ws, { url: '/ws/terminal?engine=codex&command=interactive' })
      await vi.waitFor(() => expect(mocks.acquire).toHaveBeenCalledOnce())
      if (event === 'shutdown') cleanupTerminal()
      else ws.emit(event)
      lease.resolve(mocks.release)
      await vi.waitFor(() => expect(mocks.release).toHaveBeenCalledOnce())
      expect(mocks.spawn).not.toHaveBeenCalled()
      expect(ws.close).toHaveBeenCalledTimes(event === 'shutdown' ? 1 : 0)
    },
  )

  it('refuses late connections on a retired route', async () => {
    attachTerminalWebSocket(null as unknown as Server)
    cleanupTerminal()
    const ws = Object.assign(new EventEmitter(), { close: vi.fn() })
    mocks.route.emit('connection', ws, { url: '/ws/terminal?engine=codex&command=interactive' })
    expect(ws.close).toHaveBeenCalledOnce()
    expect(mocks.acquire).not.toHaveBeenCalled()
    expect(mocks.spawn).not.toHaveBeenCalled()
  })
})
