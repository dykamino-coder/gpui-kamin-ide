import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { disposeWarmShells, takeWarmShell } from './warm-shell'

const spawn = vi.hoisted(() => vi.fn())
const runner = vi.hoisted(() => vi.fn<() => string | null>(() => null))
vi.mock('node:child_process', () => ({ spawn }))
vi.mock('./windows-job-runner', () => ({
  windowsJobRunner: runner,
  bashMayStartAhead: () => process.platform !== 'win32' || runner() !== null,
}))

afterEach(() => {
  disposeWarmShells()
  vi.useRealTimers()
  vi.clearAllMocks()
  runner.mockReset()
})

function waiting(kind: 'bash' | 'bash-hook' | 'powershell') {
  const child = Object.assign(new EventEmitter(), {
    pid: 123,
    stdin: new PassThrough(),
    exitCode: null,
    signalCode: null,
    kill: vi.fn(),
    unref: vi.fn(),
  })
  spawn.mockReturnValue(child)
  takeWarmShell('key', 'bash', ['-c'], kind, {})
  return child
}

it.runIf(process.platform === 'win32')('starts no Git Bash ahead without the job that ends it with the host', () => {
  waiting('bash')
  waiting('bash-hook')
  expect(spawn).not.toHaveBeenCalled()
  waiting('powershell')
  expect(spawn).toHaveBeenCalledOnce()
})

it('keeps immediate shutdown for jobs and Unix shells', () => {
  vi.useFakeTimers()
  if (process.platform === 'win32') runner.mockReturnValue('kamin-jobrun.exe')
  const child = waiting('bash')
  disposeWarmShells()
  expect(child.kill).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('never assigns a shell with closed stdin to a hook using the same executable and environment', () => {
  runner.mockReturnValue('kamin-jobrun.exe')
  const bash = waiting('bash')
  expect(takeWarmShell('key', 'bash', ['-c'], 'bash-hook', {})).toBeNull()
  expect(bash.stdin.destroyed).toBe(false)
})

it('uses the ready shell even when its replacement cannot start', () => {
  vi.useFakeTimers()
  const ready = waiting('powershell')
  spawn.mockImplementationOnce(() => { throw new Error('process limit') })
  expect(takeWarmShell('key', 'pwsh', [], 'powershell', {})).toBe(ready)
  expect(vi.getTimerCount()).toBe(0)
  expect(ready.kill).not.toHaveBeenCalled()
})

it('removes a failed standby without waiting for an exit event', () => {
  vi.useFakeTimers()
  const failed = waiting('powershell')
  failed.emit('error', new Error('spawn failed'))
  expect(vi.getTimerCount()).toBe(0)
  expect(failed.stdin.destroyed).toBe(true)
  expect(takeWarmShell('key', 'pwsh', [], 'powershell', {})).toBeNull()
})

it('retires idle PowerShell early and never expires a handed-off command', () => {
  vi.useFakeTimers()
  const first = waiting('powershell')
  const next = waiting('powershell')
  vi.advanceTimersByTime(119_999)
  expect(next.kill).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(next.kill).toHaveBeenCalledOnce()
  expect(first.kill).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})
