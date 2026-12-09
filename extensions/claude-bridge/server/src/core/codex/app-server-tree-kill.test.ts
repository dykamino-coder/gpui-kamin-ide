// Stopping codex on Windows must not depend on taskkill /T (which needs WMI).
import { EventEmitter } from 'node:events'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const spawned = vi.hoisted(() => [] as Array<EventEmitter & { kill: ReturnType<typeof vi.fn>; args: string[] }>)
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  spawn: (command: string, args: string[]) => {
    const proc = Object.assign(new EventEmitter(), { kill: vi.fn(), args: [command, ...args] })
    spawned.push(proc)
    return proc
  },
}))

const { killProcessTree, TREE_KILL_DEADLINE_MS } = await import('./app-server')
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!

function root() {
  return { pid: 4242, exitCode: null, signalCode: null, kill: vi.fn() } as unknown as ChildProcessWithoutNullStreams & {
    kill: ReturnType<typeof vi.fn>
  }
}

describe('stopping the codex process tree on Windows', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    spawned.length = 0
    vi.useFakeTimers()
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    vi.useRealTimers()
  })

  it('terminates the root when taskkill /T does not finish in time', () => {
    const child = root()
    killProcessTree(child)
    expect(spawned[0]!.args).toEqual(['taskkill', '/pid', '4242', '/T', '/F'])
    vi.advanceTimersByTime(TREE_KILL_DEADLINE_MS - 1)
    expect(child.kill).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(spawned[0]!.kill).toHaveBeenCalledOnce()
    expect(child.kill).toHaveBeenCalledOnce()
  })

  it.each([
    ['fails', (p: EventEmitter) => p.emit('exit', 1)],
    ['cannot start', (p: EventEmitter) => p.emit('error', new Error('ENOENT'))],
  ])('terminates the root when taskkill /T %s', (_, end) => {
    const child = root()
    killProcessTree(child)
    end(spawned[0]!)
    expect(child.kill).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(TREE_KILL_DEADLINE_MS)
    expect(child.kill).toHaveBeenCalledOnce()
  })

  it('leaves the root to taskkill when it killed the tree', () => {
    const child = root()
    killProcessTree(child)
    spawned[0]!.emit('exit', 0)
    vi.advanceTimersByTime(TREE_KILL_DEADLINE_MS)
    expect(child.kill).not.toHaveBeenCalled()
  })
})
