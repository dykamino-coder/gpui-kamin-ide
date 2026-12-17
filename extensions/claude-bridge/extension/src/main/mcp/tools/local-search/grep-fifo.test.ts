import fsp from 'node:fs/promises'
import { matchFile } from '@kamin/bridge-host/main/mcp/tools/grep-fallback-file'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { grepSearch } from '../grep-tool'
import { spawnRipgrep } from '../grep-ripgrep'

vi.mock('@kamin/bridge-host/main/mcp/tools/ripgrep-path', () => ({ ripgrepPath: async () => 'rg' }))
vi.mock('../grep-ripgrep', () => ({ spawnRipgrep: vi.fn(async () => ({
  stdout: '', stderr: '', code: 1, timedOut: false, truncated: false,
})) }))

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grep-fifo-'))
  vi.clearAllMocks()
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

it.skipIf(process.platform !== 'linux').each([
  ['input', true, false],
  ['.ignore', false, true],
  ['.rgignore', false, false],
] as const)('refuses a blocking %s before starting ripgrep', async (name, explicit, external) => {
  const pipe = path.join(dir, name)
  execFileSync('mkfifo', [pipe])
  const result = await grepSearch({ path: explicit ? pipe : dir, pattern: 'needle', multiline: external })
  expect(spawnRipgrep).not.toHaveBeenCalled()
  expect(result.isError).toBe(true)
  expect(result.content[0]?.text).toContain('FIFO')
})

it.skipIf(process.platform !== 'linux')('ignores a discovered file replaced by a FIFO before streaming', async () => {
  const file = path.join(dir, 'input')
  fs.writeFileSync(file, 'regular')
  fs.unlinkSync(file)
  execFileSync('mkfifo', [file])
  // A nonblocking read can still consume data if a writer is present.
  const fd = fs.openSync(file, fs.constants.O_RDWR | fs.constants.O_NONBLOCK)
  try {
    fs.writeSync(fd, 'needle\n')
    const open = fsp.open.bind(fsp)
    const spy = vi.spyOn(fsp, 'open').mockImplementation((name, flags) =>
      open(name, Number(flags) | fs.constants.O_NONBLOCK))
    try {
      expect(await matchFile(/needle/, file, 'content', false, false, 1)).toBeNull()
      // Even with a writer attached, no bytes should have been consumed.
      expect(fs.readSync(fd, Buffer.alloc(7))).toBe(7)
      expect(Number(spy.mock.calls[0]?.[1]) & fs.constants.O_NONBLOCK).toBe(fs.constants.O_NONBLOCK)
    } finally {
      spy.mockRestore()
    }
  } finally {
    fs.closeSync(fd)
  }
})
