import { execFile, spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { findWindowsJobRunner, windowsJobRunner, type RunnerProbe } from './windows-job-runner'

vi.mock('node:child_process', () => ({ spawnSync: vi.fn(() => ({ status: 1 })), execFile: vi.fn() }))

const hostDir = join('install', 'runtime')
const shipped = join(hostDir, '..', 'kamin-jobrun.exe')
const probe = (over: Partial<RunnerProbe>): RunnerProbe => ({
  platform: 'win32',
  env: {},
  execPath: join(hostDir, 'kaminhost.exe'),
  exists: (path) => path === shipped,
  works: () => true,
  ...over,
})

describe('Windows job runner lookup', () => {
  it.runIf(process.platform === 'win32')('is tried without holding the host, once', async () => {
    vi.resetModules()
    const { prepareWindowsJobRunner, windowsJobRunner } = await import('./windows-job-runner')
    vi.stubEnv('KAMIN_JOBRUN_EXE', process.execPath)
    vi.mocked(execFile).mockImplementation(((_file: string, _args: string[], _options: object, done: (error: Error | null) => void) => { setImmediate(done, null) }) as never)
    try {
      await prepareWindowsJobRunner()
      expect(windowsJobRunner()).toBe(process.execPath)
      await prepareWindowsJobRunner()
      expect(execFile).toHaveBeenCalledOnce()
      expect(spawnSync).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('never retries an unavailable job probe during the host lifetime', () => {
    vi.stubEnv('KAMIN_JOBRUN_EXE', process.execPath)
    try {
      for (let i = 0; i < 20; i++) expect(windowsJobRunner()).toBeNull()
      expect(spawnSync).toHaveBeenCalledTimes(process.platform === 'win32' ? 1 : 0)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('uses the runner shipped beside the runtime directory', () => {
    expect(findWindowsJobRunner(probe({}))).toBe(shipped)
  })

  it('is absent on other platforms without touching the disk', () => {
    const exists = vi.fn(() => true)
    expect(findWindowsJobRunner(probe({ platform: 'linux', exists }))).toBeNull()
    expect(exists).not.toHaveBeenCalled()
  })

  it('prefers an explicit path and falls back to the host directory', () => {
    const explicit = join('elsewhere', 'kamin-jobrun.exe')
    const env = { KAMIN_JOBRUN_EXE: explicit }
    expect(findWindowsJobRunner(probe({ env, exists: () => true }))).toBe(explicit)
    const beside = join(hostDir, 'kamin-jobrun.exe')
    expect(findWindowsJobRunner(probe({ exists: (path) => path === beside }))).toBe(beside)
  })

  it('is absent when no runner exists or the found one cannot set a job up', () => {
    expect(findWindowsJobRunner(probe({ exists: () => false }))).toBeNull()
    expect(findWindowsJobRunner(probe({ works: () => false }))).toBeNull()
  })
})