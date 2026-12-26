import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { connect, mocks } from './terminal-fixture.test-support'
import { createServer } from 'node:http'
import { WebSocket } from 'ws'
import { attachTerminalWebSocket } from './terminal'

describe('terminal output at process exit', () => {
  it('delivers the pending tail to a real WebSocket client before exit', async () => {
    const events = new EventEmitter()
    mocks.spawn.mockReturnValue({
      kill: vi.fn(),
      onData: (fn: (...args: any[]) => void) => events.on('data', fn),
      onExit: (fn: (...args: any[]) => void) => events.on('exit', fn),
    })
    mocks.acquire.mockResolvedValue(mocks.release)
    const server = createServer()
    attachTerminalWebSocket(server)
    const route = mocks.route
    server.on('upgrade', (request, socket, head) => {
      route.handleUpgrade(request, socket, head, (ws: WebSocket) => route.emit('connection', ws, request))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as { port: number }).port
    const client = new WebSocket(`ws://127.0.0.1:${port}/ws/terminal?engine=codex&command=interactive`)
    const frames: unknown[] = []
    client.on('message', (raw) => frames.push(JSON.parse(String(raw))))
    try {
      await new Promise<void>((resolve, reject) => client.once('open', resolve).once('error', reject))
      await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledOnce())
      events.emit('data', 'final diagnostic\r\n')
      events.emit('exit', { exitCode: 1 })
      await vi.waitFor(() => expect(client.readyState).toBe(WebSocket.CLOSED))
      expect(frames).toEqual([
        { type: 'output', data: 'final diagnostic\r\n' },
        { type: 'exit', code: 1 },
      ])
      expect(mocks.release).toHaveBeenCalledOnce()
    } finally {
      client.terminate()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      route.close()
    }
  })

  it.each(['?engine=claude&command=interactive', '?engine=codex&command=interactive'])(
    'delivers the PTY tail once before exit for %s',
    async (query) => {
      const { ws, pty, process } = await connect(query)
      vi.useFakeTimers()
      process.emit('data', 'last diagnostic: ')
      process.emit('data', 'startup failed\r\n')
      expect(ws.send).not.toHaveBeenCalled()
      process.emit('exit', { exitCode: 1 })
      expect(ws.send.mock.calls.map(([frame]) => JSON.parse(frame))).toEqual([
        { type: 'output', data: 'last diagnostic: startup failed\r\n' },
        { type: 'exit', code: 1 },
      ])
      expect(ws.send.mock.invocationCallOrder.at(-1)).toBeLessThan(ws.close.mock.invocationCallOrder[0]!)
      expect(vi.getTimerCount()).toBe(0)
      vi.runAllTimers()
      process.emit('data', 'late event')
      expect(ws.send).toHaveBeenCalledTimes(2)
      ws.emit('close')
      expect(pty.kill).not.toHaveBeenCalled()
      if (query.includes('codex')) expect(mocks.release).toHaveBeenCalledOnce()
      else expect(mocks.acquire).not.toHaveBeenCalled()
    },
  )

  it('reuses two timers across a burst and flushes at the original deadline', async () => {
    const { ws, process } = await connect('?engine=codex&command=interactive')
    vi.useFakeTimers()
    const timer = vi.spyOn(globalThis, 'setTimeout')
    try {
      for (let i = 0; i < 32; ++i) {
        process.emit('data', 'x')
        expect(ws.send).not.toHaveBeenCalled()
        vi.advanceTimersByTime(1)
      }
      expect(timer).toHaveBeenCalledTimes(2)
      expect(ws.send.mock.calls.map(([frame]) => JSON.parse(frame))).toEqual([{ type: 'output', data: 'x'.repeat(32) }])
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      timer.mockRestore()
    }
  })

  it('does not repeat output already sent by the debounce timer', async () => {
    const { ws, process } = await connect('?engine=claude&command=interactive')
    vi.useFakeTimers()
    process.emit('data', 'already delivered')
    vi.advanceTimersByTime(8)
    process.emit('exit', { exitCode: 0 })
    vi.runAllTimers()
    expect(ws.send.mock.calls.map(([frame]) => JSON.parse(frame))).toEqual([
      { type: 'output', data: 'already delivered' },
      { type: 'exit', code: 0 },
    ])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('discards a disconnected client tail and keeps the lease until the process actually exits', async () => {
    const { ws, pty, process } = await connect('?engine=codex&command=interactive')
    vi.useFakeTimers()
    process.emit('data', 'undelivered')
    ws.readyState = 3
    ws.emit('error', new Error('client gone'))
    ws.emit('close')
    process.emit('data', 'late output')
    expect(pty.kill).toHaveBeenCalledOnce()
    expect(mocks.release).not.toHaveBeenCalled()
    // Only the deadline for the process to stop is left.
    expect(vi.getTimerCount()).toBe(1)
    process.emit('exit', { exitCode: 1 })
    process.emit('exit', { exitCode: 1 })
    vi.runAllTimers()
    expect(mocks.release).toHaveBeenCalledOnce()
    expect(ws.send).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('clears pending timers even if the socket closed before its close handler', async () => {
    const { ws, process } = await connect('?engine=claude&command=interactive')
    vi.useFakeTimers()
    process.emit('data', 'unsendable')
    ws.readyState = 3
    process.emit('exit', { exitCode: 1 })
    expect(vi.getTimerCount()).toBe(0)
    expect(ws.send).not.toHaveBeenCalled()
  })

  it('does not send exit on an errored socket that still reports OPEN', async () => {
    const { ws, process } = await connect('?engine=codex&command=interactive')
    vi.useFakeTimers()
    process.emit('data', 'pending tail')
    ws.emit('error', new Error('transport failed'))
    expect(mocks.release).not.toHaveBeenCalled()
    process.emit('exit', { exitCode: 1 })
    expect(mocks.release).toHaveBeenCalledOnce()
    expect(ws.send).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('terminal redraw', () => {
  const say = (ws: EventEmitter, message: unknown) => ws.emit('message', JSON.stringify(message))

  it('changes the size and puts it back, because the same size signals nothing', async () => {
    const { ws, pty } = await connect('?engine=codex&command=interactive')
    vi.useFakeTimers()
    say(ws, { type: 'resize', cols: 120, rows: 40 })
    pty.resize.mockClear()

    say(ws, { type: 'refresh' })
    say(ws, { type: 'refresh' })
    expect(pty.resize.mock.calls).toEqual([[119, 40]])
    vi.advanceTimersByTime(150)
    expect(pty.resize.mock.calls).toEqual([
      [119, 40],
      [120, 40],
    ])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps the size the browser set while a redraw was in flight', async () => {
    const { ws, pty } = await connect('?engine=codex&command=interactive')
    vi.useFakeTimers()
    say(ws, { type: 'refresh' })
    say(ws, { type: 'resize', cols: 100, rows: 30 })
    vi.advanceTimersByTime(1000)
    expect(pty.resize.mock.calls).toEqual([
      [79, 24],
      [100, 30],
    ])
  })

  it('leaves no timer when the process exits or the browser leaves during a redraw', async () => {
    const exiting = await connect('?engine=codex&command=interactive')
    vi.useFakeTimers()
    say(exiting.ws, { type: 'refresh' })
    exiting.process.emit('exit', { exitCode: 0 })
    expect(vi.getTimerCount()).toBe(0)
    say(exiting.ws, { type: 'refresh' })
    expect(exiting.pty.resize).toHaveBeenCalledTimes(1)
    vi.useRealTimers()

    mocks.spawn.mockClear()
    const leaving = await connect('?engine=codex&command=interactive')
    vi.useFakeTimers()
    say(leaving.ws, { type: 'refresh' })
    leaving.ws.emit('close')
    // The redraw timer is gone; the deadline for the process to stop remains.
    expect(vi.getTimerCount()).toBe(1)
    leaving.process.emit('exit', { exitCode: 0 })
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('terminal output flow', () => {
  const say = (ws: EventEmitter, message: unknown) => ws.emit('message', JSON.stringify(message))
  it('pauses the CLI while the page has not drawn its output and lets it run when the page reports', async () => {
    mocks.spawn.mockClear()
    const { ws, pty, process } = await connect('?engine=codex&command=interactive')
    vi.useFakeTimers()
    try {
      const chunk = 'x'.repeat(300 * 1024)
      process.emit('data', chunk)
      vi.advanceTimersByTime(40)
      say(ws, { type: 'drawn', total: 1024 })
      expect(pty.pause).not.toHaveBeenCalled()
      process.emit('data', chunk)
      vi.advanceTimersByTime(40)
      expect(pty.pause).toHaveBeenCalledOnce()
      say(ws, { type: 'drawn', total: 600 * 1024 })
      expect(pty.resume).toHaveBeenCalledOnce()
      // A slow connection holds the output in the socket: the same pause.
      ws.bufferedAmount = 600 * 1024
      process.emit('data', 'y')
      vi.advanceTimersByTime(40)
      expect(pty.pause).toHaveBeenCalledTimes(2)
      // Only the stop deadline is left after the page goes, and nothing after the exit.
      ws.emit('close')
      expect(pty.resume).toHaveBeenCalledTimes(2)
      expect(vi.getTimerCount()).toBe(1)
      process.emit('exit', { exitCode: 0 })
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
