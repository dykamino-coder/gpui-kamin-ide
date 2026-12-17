import { EventEmitter } from 'node:events'
import { spawn as realSpawn } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { endProcessTree, endProcessTreeSync, TREE_KILL_DEADLINE_MS, type TreeRoot } from '../process-tree'

type Killer = EventEmitter & { kill: ReturnType<typeof vi.fn>; args: string[] }

function double(behave: (killer: Killer) => void) {
  const killers: Killer[] = []
  const spawn = vi.fn((command: string, args: string[]) => {
    const killer = Object.assign(new EventEmitter(), { kill: vi.fn(), args: [command, ...args] })
    killers.push(killer)
    queueMicrotask(() => behave(killer))
    return killer
  }) as unknown as typeof import('node:child_process').spawn
  return { spawn, killers }
}

function root(): TreeRoot & { kill: ReturnType<typeof vi.fn> } {
  return { pid: 4242, exitCode: null, signalCode: null, kill: vi.fn(() => true) }
}

afterEach(() => vi.useRealTimers())

describe('ending a process tree on Windows', () => {
  it('ends the tree with taskkill /T when it succeeds, and leaves the root to it', async () => {
    const { spawn, killers } = double((k) => k.emit('exit', 0))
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
    await vi.advanceTimersByTimeAsync(TREE_KILL_DEADLINE_MS - 1)
    expect(child.kill).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(await ended).toMatchObject({ tree: false, via: 'root', reason: expect.stringContaining('did not finish') })
    expect(killers[0]!.kill).toHaveBeenCalledOnce()
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL')
  })

  it('terminates the root when taskkill /T fails', async () => {
    const { spawn } = double((k) => k.emit('exit', 1))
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
    const { spawn } = double((k) => k.emit('exit', 128))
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
        expect.objectContaining({ timeout: TREE_KILL_DEADLINE_MS }),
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
