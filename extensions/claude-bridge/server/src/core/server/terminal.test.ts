import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, type Server } from 'node:http'
import { WebSocket } from 'ws'

const mocks = vi.hoisted(() => ({
  route: null as any,
  spawn: vi.fn(),
  release: vi.fn(async () => {}),
  acquire: vi.fn(),
}))
vi.mock('./ws', () => ({
  registerWsRoute: (_path: string, wss: unknown) => {
    mocks.route = wss
  },
}))
vi.mock('node-pty', () => ({ spawn: mocks.spawn }))
vi.mock('../codex/codex-runtime', () => ({
  codexRuntime: () => ({ home: '/bridge/account', acquireTerminal: mocks.acquire }),
}))
// The host's real launcher (for example node + codex.js on Windows) would prefix the argv under test.
vi.mock('../codex/binary', () => ({ resolveCodexCommand: () => ({ command: 'codex', args: [] }) }))
import { attachTerminalWebSocket, cleanupTerminal, getTerminalSessionCount, TERMINAL_STOP_GRACE_MS } from './terminal'

afterEach(() => {
  cleanupTerminal()
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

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
    expect(pty.kill).toHaveBeenCalledTimes(2)
    if (globalThis.process.platform !== 'win32') expect(pty.kill).toHaveBeenLastCalledWith('SIGKILL')
    vi.advanceTimersByTime(TERMINAL_STOP_GRACE_MS)
    expect(pty.kill).toHaveBeenCalledTimes(2)
    expect(getTerminalSessionCount()).toBe(1)
    process.emit('exit', { exitCode: 137 })
    expect(getTerminalSessionCount()).toBe(0)
    expect(mocks.release).toHaveBeenCalledOnce()
  })

  it('is ended without grace when the server shuts down', async () => {
    const { ws, pty } = await connect('?engine=codex&command=interactive')
    vi.useFakeTimers()
    ws.emit('close')
    cleanupTerminal()
    expect(pty.kill).toHaveBeenCalledTimes(2)
    expect(getTerminalSessionCount()).toBe(0)
  })
})

async function connect(query = '') {
  const process = new EventEmitter()
  const pty = {
    kill: vi.fn(),
    write: vi.fn(),
    resize: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    onData: (fn: (...args: any[]) => void) => process.on('data', fn),
    onExit: (fn: (...args: any[]) => void) => process.on('exit', fn),
  }
  mocks.spawn.mockReturnValue(pty)
  mocks.acquire.mockResolvedValue(mocks.release)
  const ws = Object.assign(new EventEmitter(), { readyState: 1, bufferedAmount: 0, send: vi.fn(), close: vi.fn() })
  attachTerminalWebSocket(null as unknown as Server)
  mocks.route.emit('connection', ws, { url: `/ws/terminal${query}` })
  await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledOnce())
  return { ws, pty, process }
}

describe('terminal launch contract', () => {
  it.each([
    '',
    'engine=unknown&command=interactive',
    'engine=claude&command=unknown',
    'engine=codex',
    'command=interactive',
  ])('closes an unknown or incomplete pair without spawning a shell: %s', async (query) => {
    const ws = Object.assign(new EventEmitter(), { readyState: 1, send: vi.fn(), close: vi.fn() })
    attachTerminalWebSocket(null as unknown as Server)
    mocks.route.emit('connection', ws, { url: `/ws/terminal?${query}` })
    await vi.waitFor(() => expect(ws.close).toHaveBeenCalledOnce())
    expect(mocks.spawn).not.toHaveBeenCalled()
    expect(mocks.acquire).not.toHaveBeenCalled()
    expect(JSON.parse(ws.send.mock.calls[0]![0])).toMatchObject({
      type: 'error',
      data: expect.stringContaining('Unknown'),
    })
  })
  it.each(['interactive', 'usage'])('launches Codex %s in the leased foreground process', async (command) => {
    await connect(`?engine=codex&command=${command}`)
    expect(mocks.acquire).toHaveBeenCalledOnce()
    expect(mocks.spawn.mock.calls[0]![1]).toEqual(['--no-daemon'])
  })
  it('keeps the read-only Codex login status invocation unchanged', async () => {
    await connect('?engine=codex&command=status')
    expect(mocks.spawn.mock.calls[0]![1]).toEqual(['login', 'status'])
  })
  it('passes the actual shared runtime CODEX_HOME to the Codex driver, overriding inherited personal settings', async () => {
    vi.stubEnv('CODEX_HOME', '/personal/account')
    await connect('?engine=codex&command=interactive')
    expect(mocks.spawn.mock.calls[0]![2].env.CODEX_HOME).toBe('/bridge/account')
  })
  it('launches resume directly under an exclusive lease, held past disconnect until process exit', async () => {
    const { ws, pty, process } = await connect('?engine=codex&command=resume')
    expect(mocks.acquire).toHaveBeenCalledOnce()
    expect(mocks.spawn.mock.calls[0]![1]).toEqual(['--no-daemon', 'resume', '--last'])
    expect(mocks.spawn.mock.calls[0]![2].env.CODEX_HOME).toBe('/bridge/account')
    ws.emit('close')
    expect(pty.kill).toHaveBeenCalledOnce()
    expect(mocks.release).not.toHaveBeenCalled()
    process.emit('exit', { exitCode: 0 })
    await vi.waitFor(() => expect(mocks.release).toHaveBeenCalledOnce())
  })
  it('never spawns a CLI when another account writer owns the home', async () => {
    mocks.acquire.mockRejectedValueOnce(new Error('home is busy'))
    const ws = Object.assign(new EventEmitter(), { readyState: 1, send: vi.fn(), close: vi.fn() })
    attachTerminalWebSocket(null as unknown as Server)
    mocks.route.emit('connection', ws, { url: '/ws/terminal?engine=codex&command=interactive' })
    await vi.waitFor(() => expect(ws.close).toHaveBeenCalledOnce())
    expect(mocks.spawn).not.toHaveBeenCalled()
    expect(JSON.parse(ws.send.mock.calls[0]![0]).data).toContain('home is busy')
  })
})

describe('a console action that types a TUI command', () => {
  /** The Antigravity Usage console with a fake CLI; `frames` — what the browser got. */
  async function usageConsole(write = vi.fn()) {
    const events = new EventEmitter()
    mocks.spawn.mockReturnValue({
      kill: vi.fn(),
      write,
      onData: (fn: (...args: any[]) => void) => events.on('data', fn),
      onExit: (fn: (...args: any[]) => void) => events.on('exit', fn),
    })
    const server = createServer()
    attachTerminalWebSocket(server)
    const route = mocks.route
    server.on('upgrade', (request, socket, head) => {
      route.handleUpgrade(request, socket, head, (ws: WebSocket) => route.emit('connection', ws, request))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as { port: number }).port
    const client = new WebSocket(`ws://127.0.0.1:${port}/ws/terminal?engine=antigravity&command=usage`)
    const frames: { type: string; data?: string }[] = []
    client.on('message', (raw) => frames.push(JSON.parse(String(raw))))
    await new Promise<void>((resolve, reject) => client.once('open', resolve).once('error', reject))
    await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledOnce())
    const close = async () => {
      client.terminate()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      route.close()
    }
    return { events, write, client, frames, close }
  }
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

  it('types the command once after the prompt, the text and Enter apart', async () => {
    const cli = await usageConsole()
    try {
      cli.events.emit('data', 'Signing in...')
      await pause(400)
      expect(cli.write).not.toHaveBeenCalled()
      cli.events.emit('data', '\x1b[2m? for \x1b[0mshortcuts')
      cli.events.emit('data', '? for shortcuts')
      await vi.waitFor(() => expect(cli.write.mock.calls).toEqual([['/usage'], ['\r']]))
      await pause(400)
      expect(cli.write).toHaveBeenCalledTimes(2)
    } finally {
      await cli.close()
    }
  })

  it('finds a prompt drawn with cursor moves and window titles instead of spaces', async () => {
    const cli = await usageConsole()
    try {
      cli.events.emit('data', '\x1b]0;agy\x07\x1b[3;1H?\x1b[1Cfor\x1b')
      cli.events.emit('data', '[1Cshort\x1b[0Kcuts')
      await vi.waitFor(() => expect(cli.write.mock.calls).toEqual([['/usage'], ['\r']]))
    } finally {
      await cli.close()
    }
  })

  it('leaves the command to the user who typed first', async () => {
    const cli = await usageConsole()
    try {
      cli.client.send(JSON.stringify({ type: 'input', data: 'x', user: true }))
      await vi.waitFor(() => expect(cli.write).toHaveBeenCalledWith('x'))
      cli.events.emit('data', '? for shortcuts')
      await pause(800)
      expect(cli.write.mock.calls).toEqual([['x']])
    } finally {
      await cli.close()
    }
  })

  it("keeps typing after the terminal answers the CLI's queries by itself", async () => {
    const cli = await usageConsole()
    try {
      // xterm.js replies to device-attributes and colour queries and reports focus.
      for (const data of ['\x1b[?1;2c', '\x1b]11;rgb:0a0a/0c0c/0f0f\x1b\\', '\x1b[I'])
        cli.client.send(JSON.stringify({ type: 'input', data }))
      await vi.waitFor(() => expect(cli.write).toHaveBeenCalledTimes(3))
      cli.events.emit('data', '? for shortcuts')
      await vi.waitFor(() => expect(cli.write.mock.calls.slice(3)).toEqual([['/usage'], ['\r']]))
    } finally {
      await cli.close()
    }
  })

  it('shows "Type /usage" when the console cannot take the command', async () => {
    const write = vi.fn(() => {
      throw new Error('EIO: pty closed')
    })
    const cli = await usageConsole(write)
    try {
      cli.events.emit('data', '? for shortcuts')
      // A frame of its own: written into the stream, the TUI's next redraw would erase it.
      await vi.waitFor(() =>
        expect(cli.frames.filter((f) => f.type === 'notice')).toEqual([{ type: 'notice', data: 'Type /usage' }]),
      )
      expect(
        cli.frames
          .filter((f) => f.type === 'output')
          .map((f) => f.data)
          .join(''),
      ).not.toContain('Type /usage')
      expect(write).toHaveBeenCalledOnce()
    } finally {
      await cli.close()
    }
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
      expect(vi.getTimerCount()).toBe(1)
      process.emit('exit', { exitCode: 0 })
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
