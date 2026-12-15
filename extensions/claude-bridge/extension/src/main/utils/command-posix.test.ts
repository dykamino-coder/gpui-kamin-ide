import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { whichExecutable } from './command-runtime'

describe.skipIf(process.platform === 'win32')('POSIX command lookup', () => {
  const roots: string[] = []
  function directory() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge path-'))
    roots.push(root)
    return root
  }

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    vi.useRealTimers()
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
  })

  it('finds the first executable regular file without a which program on PATH', async () => {
    const dirs = Array.from({ length: 4 }, directory)
    vi.stubEnv('PATH', dirs.join(':'))
    fs.mkdirSync(path.join(dirs[0]!, 'rg'))
    fs.writeFileSync(path.join(dirs[1]!, 'rg'), 'not executable', { mode: 0o600 })
    const link = path.join(dirs[2]!, 'rg')
    fs.symlinkSync(process.execPath, link)
    fs.symlinkSync(process.execPath, path.join(dirs[3]!, 'rg'))
    expect(await whichExecutable('rg')).toBe(link)
    expect(await whichExecutable('RG')).toBeNull()
    expect(await whichExecutable(link)).toBe(link)
    expect(await whichExecutable('')).toBeNull()
  })

  it('keeps relative PATH entries anchored to the host when the child has a different cwd', async () => {
    const root = directory()
    fs.symlinkSync(process.execPath, path.join(root, 'git'))
    vi.stubEnv('PATH', path.relative(process.cwd(), root))
    const result = await whichExecutable('git')
    expect(path.isAbsolute(result!)).toBe(true)
    expect(fs.realpathSync(result!)).toBe(fs.realpathSync(process.execPath))
  })

  it('stops probing later directories after a timeout', async () => {
    vi.useFakeTimers()
    vi.stubEnv('PATH', '/slow:/second')
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    const access = vi.spyOn(fs.promises, 'access').mockImplementation(() => pending)
    const answer = whichExecutable('rg', process.platform, 50)
    await vi.advanceTimersByTimeAsync(50)
    expect(await answer).toBeNull()
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(access).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})
