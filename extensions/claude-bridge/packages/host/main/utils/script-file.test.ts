import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import { shellStorage } from './shell-storage'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { powerShellStatusTrailer } from './powershell-status'
import {
  assertCmdLineFits,
  CMD_LINE_LIMIT,
  REMOVE_DEADLINE_MS,
  removeScriptFile,
  scriptInvocation,
  writeScriptFile,
} from './script-file'

describe('script files', () => {
  it('removes abandoned snapshots but preserves live, unknown and unrelated files', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapshot-owners-'))
    const scripts = shellStorage('scripts', dir)
    fs.mkdirSync(scripts, { mode: 0o700 })
    const names = ['snapshot-1001-1234567890abcdef.sh', 'snapshot-1002-1234567890abcdef.sh',
      'snapshot-1003-1234567890abcdef.sh', 'snapshot-1001-unrelated.sh', 'cmd-not-owned.sh']
    for (const name of names) {
      const file = path.join(scripts, name)
      fs.writeFileSync(file, '')
      fs.utimesSync(file, 1, 1)
    }
    vi.resetModules()
    const { writeScriptFile } = await import('./script-file')
    const tmp = vi.spyOn(os, 'tmpdir').mockReturnValue(dir)
    const kill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (signal !== 0) throw new Error('unexpected signal')
      if (pid === 1002) return true
      throw Object.assign(new Error(), { code: pid === 1001 ? 'ESRCH' : 'EPERM' })
    })
    try {
      writeScriptFile('echo test', '.sh').dispose()
      expect(fs.readdirSync(scripts).sort()).toEqual(names.slice(1).sort())
      expect(kill.mock.calls.every(([, signal]) => signal === 0)).toBe(true)
    } finally {
      kill.mockRestore()
      tmp.mockRestore()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses a redirected script directory before writing or sweeping', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'script-link-'))
    const target = path.join(dir, 'target')
    fs.mkdirSync(target, { mode: 0o700 })
    const tmp = vi.spyOn(os, 'tmpdir').mockReturnValue(dir)
    try {
      fs.symlinkSync(target, shellStorage('scripts', dir), 'junction')
      expect(() => writeScriptFile('echo test', '.sh')).toThrow()
      expect(fs.readdirSync(target)).toEqual([])
    } finally {
      tmp.mockRestore()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('removes a partially written script when persistence fails', () => {
    let created = ''
    const open = fs.openSync
    const spy = vi.spyOn(fs, 'openSync').mockImplementation((file, flags, mode) => {
      const fd = open(file, flags, mode)
      if (flags === 'wx') created = String(file)
      return fd
    })
    const write = vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(() => { throw new Error('disk full') })
    try {
      expect(() => writeScriptFile('echo test', '.sh')).toThrow('disk full')
      expect(created).not.toBe('')
      expect(fs.existsSync(created)).toBe(false)
    } finally {
      spy.mockRestore()
      write.mockRestore()
      if (created && fs.existsSync(created)) fs.unlinkSync(created)
    }
  })

  it('stores the script byte for byte: UTF-8 without BOM, line endings untouched', () => {
    const content = 'echo привет\r\necho ok\n'
    const file = writeScriptFile(content, '.sh')
    try {
      const bytes = fs.readFileSync(file.path)
      expect(bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(false)
      expect(bytes.equals(Buffer.from(content, 'utf8'))).toBe(true)
    } finally {
      file.dispose()
    }
    expect(fs.existsSync(file.path)).toBe(false)
    file.dispose()
  })

  it('passes only a short loader, never the script, to the shell', () => {
    const script = 'x'.repeat(100_000)
    const posix = scriptInvocation('bash', ['-lc'], script, 'win32')
    const ps = scriptInvocation('powershell', ['-NoProfile', '-Command'], script)
    try {
      expect(posix.args).toEqual(['-lc', posix.loader])
      expect(posix.loader).toMatch(/^\. '[^\\]+\.sh'$/)
      expect(ps.args).toEqual(['-NoProfile', '-Command', ps.loader])
      expect(ps.loader.length).toBeLessThan(500)
      // The trailer reports the last statement's status (powershell-status.ts).
      expect(fs.readFileSync(ps.file.path, 'utf8')).toBe(script + powerShellStatusTrailer(ps.file.path, script.length))
    } finally {
      posix.file.dispose()
      ps.file.dispose()
    }
  })
})

// A virtual clock: scheduled attempts run in time order; nothing really waits.
function removal(failures: number) {
  let now = 0
  const queue: Array<{ at: number; run: () => void }> = []
  const attempts: number[] = []
  const reports: string[] = []
  const deps = {
    unlink: () => {
      attempts.push(now)
      if (attempts.length <= failures) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
    },
    schedule: (run: () => void, ms: number) => void queue.push({ at: now + ms, run }),
    now: () => now,
    report: (file: string, code: string | undefined) => void reports.push(`${file}:${code}`),
  }
  const drain = () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      now = job.at
      job.run()
    }
  }
  return { deps, drain, attempts, reports, at: () => now }
}

describe('script file removal', () => {
  // Load-run: one retry after 2 s left cmd-*.sh files while Windows still held them.
  it('retries a file Windows still holds until it is gone, past the old single retry', () => {
    const r = removal(6)
    removeScriptFile('cmd-x.sh', r.deps)
    r.drain()
    expect(r.attempts).toHaveLength(7)
    expect(r.at()).toBeGreaterThan(2000)
    expect(r.reports).toEqual([])
  })

  it('reports a file still held when the deadline passes, once, and stops', () => {
    const r = removal(Infinity)
    removeScriptFile('cmd-y.sh', r.deps)
    r.drain()
    expect(r.reports).toEqual(['cmd-y.sh:EBUSY'])
    expect(r.at()).toBeLessThanOrEqual(REMOVE_DEADLINE_MS)
  })

  it('a file already gone needs no retry', () => {
    const r = removal(0)
    removeScriptFile('cmd-z.sh', {
      ...r.deps,
      unlink: () => {
        throw Object.assign(new Error('gone'), { code: 'ENOENT' })
      },
    })
    r.drain()
    expect(r.reports).toEqual([])
  })
})

describe('cmd.exe line limit', () => {
  const comspec = 'C:\\WINDOWS\\system32\\cmd.exe'
  // Measured: cmd.exe accepts a 8191-character line and refuses one more.
  const fits = 'a'.repeat(CMD_LINE_LIMIT - `${comspec} /d /s /c ""`.length)

  it('accepts a line that fits and rejects a longer one before start', () => {
    expect(() => assertCmdLineFits(fits, [], 'win32', comspec)).not.toThrow()
    expect(() => assertCmdLineFits(`${fits}a`, [], 'win32', comspec)).toThrow(/too long for cmd\.exe.*not started/)
    expect(() => assertCmdLineFits('npx', ['-y', 'Ж'.repeat(9000)], 'win32', comspec)).toThrow(/not started/)
  })

  it('does not limit POSIX shells, whose limits fail loudly', () => {
    expect(() => assertCmdLineFits('x'.repeat(100_000), [], 'linux')).not.toThrow()
  })

  it.skipIf(process.platform !== 'win32')('matches the real cmd.exe boundary', () => {
    const real = process.env.ComSpec ?? 'cmd.exe'
    const room = CMD_LINE_LIMIT - `${real} /d /s /c ""`.length
    // A command of exactly `n` characters.
    const command = (n: number) => `echo ${'a'.repeat(n - 19)} >NUL & echo T`
    const ok = spawnSync(command(room), { shell: true, encoding: 'utf8' })
    expect(ok.stdout).toContain('T')
    expect(() => assertCmdLineFits(command(room), [], 'win32', real)).not.toThrow()
    const over = spawnSync(command(room + 1), { shell: true, encoding: 'utf8' })
    expect(over.stdout).not.toContain('T')
    expect(() => assertCmdLineFits(command(room + 1), [], 'win32', real)).toThrow(/not started/)
  })
})
