import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { normalizeOutput, runForegroundCommand } from './shell-foreground'

const spawn = vi.hoisted(() => vi.fn())
const windowsJobRunner = vi.hoisted(() => vi.fn<() => string | null>(() => null))
vi.mock('node:child_process', () => ({ spawn }))
vi.mock('./windows-job-runner', () => ({ windowsJobRunner }))
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

function child() {
  return Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    pid: 123456,
    killed: false,
    exitCode: null,
    signalCode: null,
    kill: vi.fn(function (this: { killed: boolean }) {
      this.killed = true
      return true
    }),
  })
}

describe('foreground shell deadline', () => {
  it('settles even when a descendant retains the pipes after its shell exits', async () => {
    vi.useFakeTimers()
    vi.spyOn(process, 'kill').mockReturnValue(true)
    const proc = child()
    spawn.mockReturnValue(proc)
    const pending = runForegroundCommand('synthetic', 'synthetic-shell', 100, [], {})
    proc.stdout.write('synthetic output')
    // As a real ChildProcess: the exit code is set before 'exit' is emitted.
    Object.assign(proc, { exitCode: 0 })
    proc.emit('exit', 0, null)
    let settled = false
    void pending.then(() => {
      settled = true
    })
    await vi.advanceTimersByTimeAsync(6100)
    expect(settled).toBe(true)
    expect((await pending).content[0]?.text).toContain('timed out')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('returns the shell exit code after inherited pipes go idle and preserves late output', async () => {
    vi.useFakeTimers()
    const proc = child()
    spawn.mockReturnValue(proc)
    const pending = runForegroundCommand('synthetic', 'synthetic-shell', 245000, [], {})
    Object.assign(proc, { exitCode: 7 })
    proc.emit('exit', 7, null)
    await vi.advanceTimersByTimeAsync(1200)
    proc.stdout.write('tail')
    await vi.advanceTimersByTimeAsync(1200)
    proc.stderr.write(' late')
    await vi.advanceTimersByTimeAsync(2000)
    expect(vi.getTimerCount()).toBe(0)
    const result = await pending
    expect(result.exitCode).toBe(7)
    expect(result.stderr).toBe(' late')
    expect(result.content[0]?.text).toContain('tail late')
    expect(result.content[0]?.text).toContain('output pipes')
    expect(result.content[0]?.text).not.toContain('timed out')
    expect(proc.kill).not.toHaveBeenCalled()
  })

  it('bounds the pipe wait when a signal ended the shell without a numeric code', async () => {
    vi.useFakeTimers()
    const proc = child()
    spawn.mockReturnValue(proc)
    const pending = runForegroundCommand('synthetic', 'synthetic-shell', 60000, [], {})
    Object.assign(proc, { signalCode: 'SIGTERM' })
    proc.emit('exit', null, 'SIGTERM')
    await vi.advanceTimersByTimeAsync(2000)
    expect(vi.getTimerCount()).toBe(0)
    const result = await pending
    expect(result.isError).toBe(true)
    expect(result.content[0]?.text).toContain('signal SIGTERM')
    expect(result.content[0]?.text).not.toContain('timed out')
  })

  it.each([true, false])('keeps the first termination cause when cancellation comes first = %s', async cancelFirst => {
    vi.useFakeTimers()
    vi.spyOn(process, 'kill').mockReturnValue(true)
    windowsJobRunner.mockReturnValueOnce('synthetic-runner')
    const proc = child()
    spawn.mockReturnValue(proc)
    const controller = new AbortController()
    const pending = runForegroundCommand('synthetic', 'synthetic-shell', 100, [], {}, controller.signal)
    if (cancelFirst) controller.abort()
    await vi.advanceTimersByTimeAsync(150)
    if (!cancelFirst) controller.abort()
    proc.emit('close', null)
    const result = await pending
    expect(result.cancelled === true).toBe(cancelFirst)
    expect(result.content[0]?.text).toContain(cancelFirst ? 'cancelled' : 'timed out')
    expect(result.content[0]?.text).not.toContain(cancelFirst ? 'timed out' : 'cancelled')
    await vi.runAllTimersAsync()
  })

  it('drains ordinary post-exit output until close without a warning', async () => {
    vi.useFakeTimers()
    const proc = child()
    spawn.mockReturnValue(proc)
    const pending = runForegroundCommand('synthetic', 'synthetic-shell', 60000, [], {})
    proc.emit('exit', 0, null)
    proc.stdout.write('complete')
    proc.emit('close', 0)
    expect((await pending).content[0]?.text).toBe('complete')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cleans up the deadline on ordinary completion', async () => {
    vi.useFakeTimers()
    vi.spyOn(process, 'kill').mockReturnValue(true)
    const proc = child()
    spawn.mockReturnValue(proc)
    const pending = runForegroundCommand('synthetic', 'synthetic-shell', 100, [], {})
    proc.emit('close', 0)
    await pending
    expect(vi.getTimerCount()).toBe(0)
  })
  it('starts each process in the session directory, including paths with spaces', async () => {
    const proc = child()
    spawn.mockReturnValue(proc)
    const pending = runForegroundCommand(
      'pwd',
      'synthetic-shell',
      1000,
      [],
      {},
      undefined,
      undefined,
      '/session project',
    )
    expect(spawn.mock.lastCall?.[2].cwd).toBe('/session project')
    proc.emit('close', 0)
    await pending
  })

  it('runs the command through the Windows job runner and stops it by ending the runner', async () => {
    windowsJobRunner.mockReturnValueOnce('C:\\install\\kamin-jobrun.exe')
    const proc = child()
    spawn.mockReturnValue(proc)
    const stop = new AbortController()
    const pending = runForegroundCommand('sleep 600', 'bash.exe', 60_000, ['-c'], {}, stop.signal)
    expect(spawn.mock.lastCall?.slice(0, 2)).toEqual([
      'C:\\install\\kamin-jobrun.exe',
      ['bash.exe', '-c', 'sleep 600'],
    ])
    stop.abort()
    // No taskkill: the job, not a walk over parent PIDs, ends the tree.
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(proc.kill).toHaveBeenCalledWith('SIGKILL')
    proc.emit('close', null)
    const result = await pending
    expect(result.isError).toBe(true)
    expect(result.content[0]?.text).toContain('Command cancelled')
  })
})

describe('normalizeOutput', () => {
  it('drops leading blank lines and trailing whitespace and keeps the rest, CRLF included', () => {
    expect(normalizeOutput('\r\n\n  indented\r\ntail  \r\n\r\n')).toBe('  indented\r\ntail')
    expect(normalizeOutput('hi\n')).toBe('hi')
    expect(normalizeOutput('\n \n')).toBe('')
  })
})
