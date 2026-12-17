import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import { scriptDirectory } from '../../utils/script-file'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

const { spawn, runner } = vi.hoisted(() => ({ spawn: vi.fn(), runner: vi.fn<() => string | null>(() => null) }))
vi.mock('@kamin/bridge-host/main/mcp/tools/windows-job-runner', () => ({ windowsJobRunner: runner }))
vi.mock('child_process', () => ({ spawn }))
vi.mock('@kamin/bridge-host/process-tree', () => ({
  endProcessTree: (proc: { kill(): void }) => proc.kill(),
}))

afterEach(() => {
  vi.restoreAllMocks()
  vi.resetModules()
  spawn.mockReset()
  runner.mockReset()
})

function mockShell() {
  spawn.mockImplementation(() => {
    const proc = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() })
    queueMicrotask(() => {
      proc.stdout.emit('data', Buffer.from('\u0001OCB-SNAPSHOT\u0001aliases\nalias ll=ls\n'))
      proc.emit('close', 0)
    })
    return proc
  })
}

it('shares one private snapshot and removes it on host exit', async () => {
  mockShell()
  const { getOrCreateSnapshot } = await import('./shell-snapshot')
  const once = vi.spyOn(process, 'once')
  const files = await Promise.all(Array.from({ length: 8 }, () => getOrCreateSnapshot('bash')))
  const file = files[0]!
  const cleanup = once.mock.calls.find(([name]) => name === 'exit')?.[1]
  expect(cleanup).toBeDefined()
  process.removeListener('exit', cleanup!)
  try {
    expect(new Set(files).size).toBe(1)
    expect(path.dirname(file)).toBe(scriptDirectory())
    expect(path.basename(file)).toMatch(new RegExp('^snapshot-' + process.pid + '-[0-9a-f]{16}[.]sh$'))
    expect(spawn).toHaveBeenCalledTimes(2) // plain PATH and login shell
    expect(fs.readFileSync(file, 'utf8')).toContain('alias ll=ls')
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o077).toBe(0)
  } finally {
    cleanup!(0)
  }
  expect(fs.existsSync(file)).toBe(false)
})

it('falls back to the login shell without deleting a pre-existing file', async () => {
  mockShell()
  const { getOrCreateSnapshot } = await import('./shell-snapshot')
  const open = vi.spyOn(fs, 'openSync').mockImplementationOnce(() => { throw new Error('EEXIST') })
  const unlink = vi.spyOn(fs, 'unlinkSync')
  expect(await getOrCreateSnapshot('bash')).toBeNull()
  expect(open).toHaveBeenCalledWith(expect.any(String), 'wx', 0o600)
  expect(unlink).not.toHaveBeenCalled()
})

it('cleans a pending capture on unload and leaves the next host independent', async () => {
  mockShell()
  const { getOrCreateSnapshot, disposeShellSnapshot } = await import('./shell-snapshot')
  const old = getOrCreateSnapshot('bash')
  await Promise.resolve() // Both probes exited, snapshot publication is still pending.
  const closing = disposeShellSnapshot()
  const current = await getOrCreateSnapshot('bash')
  await closing
  try {
    expect(await old).toBeTruthy()
    expect(fs.existsSync((await old)!)).toBe(false)
    expect(fs.existsSync(current!)).toBe(true)
  } finally {
    await disposeShellSnapshot()
  }
  expect(fs.existsSync(current!)).toBe(false)
})

function stalled() {
  return Object.assign(new EventEmitter(), {
    stdout: Object.assign(new EventEmitter(), { destroy: vi.fn() }),
    stderr: new EventEmitter(), kill: vi.fn(),
  })
}

it('owns both Git Bash probes through the job runner and stops the jobs on unload', async () => {
  runner.mockReturnValue('jobrun.exe')
  const plain = stalled(), login = stalled()
  for (const probe of [plain, login]) probe.kill.mockReturnValue(true)
  spawn.mockReturnValueOnce(plain).mockReturnValueOnce(login)
  const { getOrCreateSnapshot, disposeShellSnapshot } = await import('./shell-snapshot')
  const pending = getOrCreateSnapshot('git bash.exe')
  await disposeShellSnapshot()
  expect(await pending).toBeNull()
  expect(spawn.mock.calls.map(([exe, args]) => [exe, ...args.slice(0, 2)])).toEqual([
    ['jobrun.exe', 'git bash.exe', '-c'],
    ['jobrun.exe', 'git bash.exe', '-ilc'],
  ])
  for (const probe of [plain, login]) {
    expect(probe.kill).toHaveBeenCalledOnce()
    expect(probe.kill).toHaveBeenCalledWith('SIGKILL')
  }
})

it('bounds the plain PATH probe even after the login shell has exited', async () => {
  vi.useFakeTimers()
  try {
    const plain = stalled()
    mockShell()
    spawn.mockReturnValueOnce(plain)
    const { getOrCreateSnapshot } = await import('./shell-snapshot')
    const pending = getOrCreateSnapshot('bash')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(plain.kill).toHaveBeenCalledOnce()
    expect(await pending).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})

it('discards an oversized profile and stops the sibling probe without waiting for EOF', async () => {
  const plain = stalled(), login = stalled()
  spawn.mockReturnValueOnce(plain).mockReturnValueOnce(login)
  const { getOrCreateSnapshot } = await import('./shell-snapshot')
  const pending = getOrCreateSnapshot('bash')
  const chunk = Buffer.alloc(65536)
  for (let i = 0; i < 65; i++) login.stdout.emit('data', chunk)
  expect(login.kill).toHaveBeenCalledOnce()
  expect(await pending).toBeNull()
  expect(plain.kill).toHaveBeenCalledOnce()
  expect(login.stdout.destroy).toHaveBeenCalledOnce()
})

it('cancels both probes when an embedded host unloads before they report', async () => {
  const plain = stalled(), login = stalled()
  spawn.mockReturnValueOnce(plain).mockReturnValueOnce(login)
  const { getOrCreateSnapshot, disposeShellSnapshot } = await import('./shell-snapshot')
  const pending = getOrCreateSnapshot('bash')
  const closing = disposeShellSnapshot()
  expect(plain.kill).toHaveBeenCalledOnce()
  expect(login.kill).toHaveBeenCalledOnce()
  await closing
  expect(await pending).toBeNull()
})
