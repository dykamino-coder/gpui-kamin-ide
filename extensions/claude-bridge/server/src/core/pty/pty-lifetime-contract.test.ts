import { afterEach, expect, it, vi } from 'vitest'
import type { IPty } from 'node-pty'

const log = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn() }))
vi.mock('../logging', async (original) => ({
  ...(await original<typeof import('../logging')>()),
  errorLog: log.error,
  warnLog: log.warn,
}))
// The doubles below have made-up pids: never sweep a real process tree.
const sweep = vi.hoisted(() => vi.fn(async () => ({ ended: true })))
vi.mock('@kamin/bridge-host/process-tree', async (original) => ({
  ...(await original<typeof import('@kamin/bridge-host/process-tree')>()),
  endProcessTree: sweep,
}))
const { awaitPtyEnd, loadNodePty, missingConptyMembers, ownPty, PTY_END_BOUND_MS, ptyEnded } =
  await import('./pty-lifetime')

afterEach(() => {
  vi.useRealTimers()
  log.error.mockClear()
  log.warn.mockClear()
})

// The owner relies on node-pty internals: an update that moves one breaks
// this test, not the server's stops.
it('the installed node-pty has every member the owner relies on', async () => {
  const nodePty = await loadNodePty()
  const pty = nodePty.spawn(process.execPath, ['-e', ''], { cols: 80, rows: 24 })
  try {
    if (process.platform === 'win32') {
      expect(pty.constructor.name).toBe('WindowsTerminal')
      expect(missingConptyMembers(pty)).toEqual([])
    } else expect(pty.constructor.name).toBe('UnixTerminal')
  } finally {
    await new Promise<void>((resolve) => {
      pty.onExit(() => resolve())
    })
  }
}, 20_000)

it('a WindowsTerminal without those members keeps its own kill and says so', async () => {
  class WindowsTerminal {
    pid = 4242
    _agent = { _useConptyDll: false, _innerPid: 0 }
    kill = vi.fn()
    onExit = vi.fn()
  }
  const pty = new WindowsTerminal()
  const kill = pty.kill
  ownPty(pty as unknown as IPty)
  expect(pty.kill).toBe(kill)
  expect(log.error).toHaveBeenCalledWith(
    'PTY lifetime: node-pty internals changed; using its plain kill',
    expect.objectContaining({ missing: expect.arrayContaining(['_close', '_agent._ptyNative.kill']) }),
  )
  await expect(ptyEnded(pty as unknown as IPty)).resolves.toBeUndefined()
})

it('a stop waits for the owner at most the bound and logs the miss', async () => {
  vi.useFakeTimers()
  // An owned terminal whose process never exits: the owner never ends.
  class UnixTerminal {
    pid = 4243
    kill = vi.fn()
    onExit = vi.fn()
  }
  const pty = ownPty(new UnixTerminal() as unknown as IPty)
  let done = false
  void awaitPtyEnd(pty, 'test stop').then(() => (done = true))
  await vi.advanceTimersByTimeAsync(PTY_END_BOUND_MS - 1)
  expect(done).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(done).toBe(true)
  expect(log.warn).toHaveBeenCalledWith(
    'PTY lifetime: process tree not confirmed ended within the bound',
    expect.objectContaining({ what: 'test stop', pid: 4243 }),
  )
})

it('a stop of an owned terminal resolves with its owner, not before', async () => {
  let exit: () => void = () => {}
  class UnixTerminal {
    pid = 4244
    kill = vi.fn()
    onExit = (listener: () => void) => void (exit = listener)
  }
  const pty = ownPty(new UnixTerminal() as unknown as IPty)
  let done = false
  const stop = awaitPtyEnd(pty, 'test stop').then(() => (done = true))
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(done).toBe(false)
  exit()
  await stop
  expect(sweep).toHaveBeenCalledWith({ pid: 4244 })
  expect(log.warn).not.toHaveBeenCalled()
})

it('a session stop resolves after the exit only once the owner has ended the tree', async () => {
  const { killPtyAndWait } = await import('./session-stop')
  let swept: () => void = () => {}
  sweep.mockImplementationOnce(() => new Promise((resolve) => (swept = () => resolve({ ended: true }))))
  const exits: Array<(event: { exitCode: number }) => void> = []
  class UnixTerminal {
    pid = 4245
    kill = vi.fn()
    onExit = (listener: (event: { exitCode: number }) => void) => {
      exits.push(listener)
      return { dispose: () => {} }
    }
  }
  const pty = ownPty(new UnixTerminal() as unknown as IPty)
  let done = false
  const stop = killPtyAndWait({ id: 'stopped', pty, state: 'running' } as never).then(() => (done = true))
  for (const exit of exits) exit({ exitCode: 0 })
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(done).toBe(false)
  swept()
  await stop
})
