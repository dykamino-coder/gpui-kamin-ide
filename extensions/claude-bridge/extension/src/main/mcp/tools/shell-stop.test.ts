import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { expect, it, vi } from 'vitest'
import { endProcessTree } from '../../../../../server/src/shared/process-tree'
import { afterBackgroundDrain, stopBackgroundProcess } from './shell-stop'

vi.mock('../../../../../server/src/shared/process-tree', () => ({
  endProcessTree: vi.fn(),
  TREE_KILL_DEADLINE_MS: 100,
}))

it('does not confirm a tree stop while a descendant still holds a pipe', async () => {
  vi.useFakeTimers()
  try {
    const pipe = { readableEnded: false, destroyed: false, unref: vi.fn() }
    const child = Object.assign(new EventEmitter(), { stdout: pipe, exitCode: null }) as unknown as ChildProcess
    vi.mocked(endProcessTree).mockImplementationOnce(async () => {
      Object.assign(child, { exitCode: 1 })
      child.emit('exit', 1)
      return { tree: true, via: 'tree' }
    })
    const finish = vi.fn()
    child.once('exit', () => afterBackgroundDrain(child, finish))
    const failed = expect(stopBackgroundProcess(child)).rejects.toThrow(/descendant/)
    await vi.advanceTimersByTimeAsync(2000)
    await failed
    expect(child.listenerCount('close')).toBe(0)
    expect(pipe.unref).toHaveBeenCalledOnce()
    expect(finish).toHaveBeenCalledExactlyOnceWith(false)
  } finally {
    vi.useRealTimers()
  }
})

it('accepts a brief drain after exit and removes the timeout', async () => {
  vi.useFakeTimers()
  try {
    const child = Object.assign(new EventEmitter(), { stderr: { readableEnded: false } }) as unknown as ChildProcess
    vi.mocked(endProcessTree).mockResolvedValueOnce({ tree: true, via: 'tree' })
    const stop = stopBackgroundProcess(child)
    await vi.advanceTimersByTimeAsync(1)
    child.emit('exit', 1)
    await vi.advanceTimersByTimeAsync(10)
    expect(child.listenerCount('close')).toBe(1)
    child.emit('close', 1)
    await stop
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

it('shares concurrent stop requests and removes the exit listener on timeout', async () => {
  vi.useFakeTimers()
  try {
    const child = new EventEmitter() as ChildProcess
    vi.mocked(endProcessTree).mockResolvedValueOnce({ tree: true, via: 'tree' })
    const stop = stopBackgroundProcess(child)
    expect(stopBackgroundProcess(child)).toBe(stop)
    expect(endProcessTree).toHaveBeenCalledExactlyOnceWith(child, { groupSignal: 'SIGTERM' })
    const failed = expect(stop).rejects.toThrow('Shell exit not confirmed')
    await vi.advanceTimersByTimeAsync(101)
    await failed
    expect(child.listenerCount('exit')).toBe(0)
    vi.mocked(endProcessTree).mockResolvedValueOnce({ tree: false, via: 'root', reason: 'tree timeout' })
    await expect(stopBackgroundProcess(child)).rejects.toThrow('tree timeout')
    expect(child.listenerCount('exit')).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})
