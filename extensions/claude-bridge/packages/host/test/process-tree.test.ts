import { EventEmitter } from 'node:events'
import { spawn as realSpawn } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { endProcessTree, endProcessTreeSync, WINDOWS_TREE_DEADLINE_MS, type TreeRoot } from '../process-tree'

type Killer = EventEmitter & { kill: ReturnType<typeof vi.fn>; args: string[]; stderr: EventEmitter }

function double(behave: (killer: Killer) => void) {
  const killers: Killer[] = []
  const spawn = vi.fn((command: string, args: string[]) => {
    const killer = Object.assign(new EventEmitter(), {
      kill: vi.fn(),
      args: [command, ...args],
      stderr: new EventEmitter(),
    })
    killers.push(killer)
    queueMicrotask(() => behave(killer))
    return killer
  }) as unknown as typeof import('node:child_process').spawn
  return { spawn, killers }
}

function root(pid = 4242): TreeRoot & { kill: ReturnType<typeof vi.fn> } {
  return { pid, exitCode: null, signalCode: null, kill: vi.fn(() => true) }
}

afterEach(() => vi.useRealTimers())

describe('ending a process tree on Windows', () => {
  it('ends the tree with taskkill /T when it succeeds, and leaves the root to it', async () => {
    const { spawn, killers } = double((k) => k.emit('close', 0))
    const child = root()
    expect(await endProcessTree(child, { spawn, platform: 'win32' })).toEqual({ tree: true, via: 'tree' })
    expect(killers[0]!.args).toEqual(['taskkill', '/pid', '4242', '/T', '/F'])
    expect(child.kill).not.toHaveBeenCalled()
  })

  it('terminates the root when taskkill /T hangs (WMI does not answer)', async () => {
    vi.useFakeTimers()
    const { spawn, killers } = double(() => undefined)
    const child = root()
    const ended = endProcessTree(child, { spawn, platform: 'win32' })
    await vi.advanceTimersByTimeAsync(WINDOWS_TREE_DEADLINE_MS - 1)
    expect(child.kill).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(await ended).toMatchObject({ tree: false, via: 'root', reason: expect.stringContaining('did not finish') })
    expect(killers[0]!.kill).toHaveBeenCalledOnce()
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL')
  })

  it('ends the trees asked for together in one run', async () => {
    const { spawn, killers } = double((k) => k.emit('close', 0))
    const ends = [1, 2, 3].map((pid) => endProcessTree(root(pid), { spawn, platform: 'win32' }))
    expect(await Promise.all(ends)).toEqual(Array(3).fill({ tree: true, via: 'tree' }))
    expect(killers.map(({ args }) => args)).toEqual([
      ['taskkill', '/pid', '1', '/pid', '2', '/pid', '3', '/T', '/F'],
    ])
  })

  it('ends only the root whose tree the shared run did not end', async () => {
    const { spawn } = double((k) => {
      k.stderr.emit('data', Buffer.from('ERROR: The process "22" not found.\r\n'))
      k.emit('close', 128)
    })
    const roots = [root(11), root(22), root(33)]
    const ends = await Promise.all(roots.map((each) => endProcessTree(each, { spawn, platform: 'win32' })))
    expect(ends.map(({ tree }) => tree)).toEqual([true, false, true])
    expect(roots.map(({ kill }) => kill.mock.calls.length)).toEqual([0, 1, 0])
  })

  it('a stop that gives up early leaves the run to the others', async () => {
    vi.useFakeTimers()
    const { spawn, killers } = double(() => undefined)
    const early = endProcessTree(root(1), { spawn, platform: 'win32', deadlineMs: 10 })
    const late = endProcessTree(root(2), { spawn, platform: 'win32' })
    await vi.advanceTimersByTimeAsync(10)
    expect(await early).toMatchObject({ tree: false, via: 'root' })
    expect(killers[0]!.kill).not.toHaveBeenCalled()
    killers[0]!.emit('close', 0)
    expect(await late).toEqual({ tree: true, via: 'tree' })
  })

  it('terminates the root when taskkill /T fails', async () => {
    const { spawn } = double((k) => k.emit('close', 1))
    const child = root()
    expect(await endProcessTree(child, { spawn, platform: 'win32' })).toMatchObject({ tree: false, via: 'root' })
    expect(child.kill).toHaveBeenCalledOnce()
  })

  it.each([
    ['reports an error', double((k) => k.emit('error', new Error('spawn taskkill ENOENT'))).spawn],
    [
      'throws',
      (() => {
        throw new Error('ENOENT')
      }) as unknown as typeof import('node:child_process').spawn,
    ],
  ])('terminates the root when taskkill is missing (spawn %s)', async (_, spawn) => {
    const child = root()
    expect(await endProcessTree(child, { spawn, platform: 'win32' })).toMatchObject({
      tree: false,
      via: 'root',
      reason: expect.stringContaining('could not start'),
    })
    expect(child.kill).toHaveBeenCalledOnce()
  })

  it('does not end a root that already exited', async () => {
    const { spawn } = double((k) => k.emit('close', 128))
    const child = { ...root(), exitCode: 0 }
    await endProcessTree(child, { spawn, platform: 'win32' })
    expect(child.kill).not.toHaveBeenCalled()
  })

  it.each([
    [0, true],
    [1, false],
    [null, false],
  ])('blocking: taskkill status %s confirms the tree: %s, otherwise the root is ended', (status, confirmed) => {
    const spawnSync = vi.fn(() => ({ status })) as unknown as typeof import('node:child_process').spawnSync
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true)
    try {
      expect(endProcessTreeSync(4242, { spawnSync, platform: 'win32' })).toBe(confirmed)
      expect(spawnSync).toHaveBeenCalledWith(
        'taskkill',
        ['/pid', '4242', '/T', '/F'],
        expect.objectContaining({ timeout: WINDOWS_TREE_DEADLINE_MS }),
      )
      expect(kill.mock.calls.some(([, signal]) => signal === 'SIGKILL')).toBe(!confirmed)
    } finally {
      kill.mockRestore()
    }
  })
})

it.each([true, false])('checks POSIX group exit promptly and respects short deadlines (exit=%s)', async (exits) => {
  vi.useFakeTimers()
  const start = Date.now()
  const kill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    if (pid === -4242 && signal === 0 && exits && Date.now() > start) {
      throw Object.assign(new Error('gone'), { code: 'ESRCH' })
    }
    return true
  })
  try {
    const ended = endProcessTree(root(), { platform: 'linux', deadlineMs: 9 })
    await vi.runAllTimersAsync()
    expect(await ended).toMatchObject({ tree: exits, via: 'tree' })
    expect(Date.now() - start).toBeLessThanOrEqual(exits ? 3 : 9)
    if (!exits) expect(Date.now() - start).toBe(9)
  } finally {
    kill.mockRestore()
  }
})

it.runIf(process.platform === 'win32')('ends six real trees asked for at once', { timeout: 30_000 }, async () => {
  const roots = Array.from({ length: 6 }, () =>
    realSpawn('cmd.exe', ['/d', '/c', 'ping -n 60 127.0.0.1 >nul'], { windowsHide: true, stdio: 'ignore' }),
  )
  await Promise.all(roots.map((child) => new Promise((r) => child.once('spawn', r))))
  const ends = await Promise.all(roots.map((child) => endProcessTree(child)))
  expect(ends).toEqual(Array(6).fill({ tree: true, via: 'tree' }))
})

describe.skipIf(process.platform === 'win32')('ending a process tree on POSIX', () => {
  it('kills the group and confirms it empty', async () => {
    const child = realSpawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      detached: true,
      stdio: 'ignore',
    })
    await new Promise((r) => child.once('spawn', r))
    expect(await endProcessTree(child)).toEqual({ tree: true, via: 'tree' })
  })
})
