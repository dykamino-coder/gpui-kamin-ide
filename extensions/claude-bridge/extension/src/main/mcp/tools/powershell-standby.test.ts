import { afterEach, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { disposeWarmShells, powerShellStandby } from './warm-shell'

const spawn = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ spawn }))
vi.mock('@kamin/bridge-host/main/mcp/tools/windows-job-runner', () => ({ windowsJobRunner: () => null }))

afterEach(() => {
  disposeWarmShells()
  vi.useRealTimers()
  vi.clearAllMocks()
  vi.unstubAllEnvs()
})

function command() {
  return powerShellStandby('pwsh', ['-Command'], {}, 'folder', 'job.ps1')
}

it.runIf(process.platform === 'win32')('starts one spare only after a quiet gap following the foreground command', () => {
  vi.useFakeTimers()
  const child = Object.assign(new EventEmitter(), {
    pid: 123, stdin: new PassThrough(), exitCode: null, signalCode: null, kill: vi.fn(), unref: vi.fn(),
  })
  spawn.mockReturnValue(child)
  const first = command()
  expect(first.take()).toBeNull()
  vi.advanceTimersByTime(10_000)
  expect(spawn).not.toHaveBeenCalled()
  first.finish()
  const next = command()
  expect(next.take()).toBeNull()
  vi.advanceTimersByTime(1000)
  expect(spawn).not.toHaveBeenCalled()
  next.finish()
  vi.advanceTimersByTime(1000)
  expect(spawn).toHaveBeenCalledOnce()
  const warm = command()
  expect(warm.take()).toBe(child)
  expect(child.stdin.read().toString()).toBe('folder\njob.ps1\n')
  disposeWarmShells()
  warm.finish()
  vi.advanceTimersByTime(1000)
  expect(spawn).toHaveBeenCalledOnce()
  expect(child.kill).not.toHaveBeenCalled()
})

it.runIf(process.platform === 'win32')('skips standby on shutdown, background actions and disabled pooling', () => {
  vi.useFakeTimers()
  const first = command()
  first.take()
  first.finish()
  disposeWarmShells()
  vi.advanceTimersByTime(1000)
  const pending = command()
  pending.take()
  pending.finish()
  command() // Background commands never take a waiting shell.
  vi.advanceTimersByTime(1000)
  vi.stubEnv('KAMIN_WARM_SHELL', '0')
  const off = command()
  off.take()
  off.finish()
  vi.advanceTimersByTime(1000)
  expect(spawn).not.toHaveBeenCalled()
})
