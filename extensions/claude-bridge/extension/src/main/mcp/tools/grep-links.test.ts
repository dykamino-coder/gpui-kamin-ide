import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { grepSearch } from './grep-tool'
import { warmSearch } from '@kamin/bridge-host/main/mcp/tools/warm-search'

vi.mock('@kamin/bridge-host/main/mcp/tools/ripgrep-path', () => ({ ripgrepPath: async () => 'rg' }))
vi.mock('@kamin/bridge-host/main/mcp/tools/local-search/local-grep', () => ({ localGrep: () => null }))

afterEach(() => { vi.restoreAllMocks() })

it('distinguishes dangling child links from failed searches, including localized rg errors', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grep-links-'))
  const child = path.join(root, 'missing target')
  const link = path.join(root, 'broken link')
  const errors = vi.spyOn(warmSearch(), 'run')
  const run = async (stderr: string, base = root) => {
    errors.mockResolvedValueOnce({ stdout: Buffer.alloc(0), stderr, code: 2, truncated: false, timedOut: false })
    return grepSearch({ pattern: 'TRACKER_NOT_LOADED', path: base, glob: '!**/node_modules/**', head_limit: 20 })
  }
  try {
    await fs.mkdir(child)
    await fs.symlink(child, link, process.platform === 'win32' ? 'junction' : 'dir')
    await fs.rmdir(child)
    const error = 'rg: ' + link + ': Системе не удается найти указанный путь. (os error 3)'
    const result = await run(error)
    expect(result.isError).toBeFalsy()
    expect(result.content[0]?.text).toContain('No matches found in readable files')
    expect(result.content[0]?.text).toContain('1 broken symbolic link')
    expect(result.content[0]?.text).not.toContain(root)
    // kamin-search writes path diagnostics directly, without rg's program prefix.
    const workerError = error.slice('rg: '.length)
    expect((await run(workerError)).content).toEqual(result.content)
    expect((await run(workerError + '\ninvalid regex')).isError).toBe(true)
    expect((await run(workerError, link)).isError).toBe(true)
    expect((await run(error, link)).isError).toBe(true)
    expect((await run(error + '\nrg: invalid regex')).isError).toBe(true)
    expect((await run(error.replace('error 3', 'error 5'))).isError).toBe(true)
    expect((await run(error.replace(link, child))).isError).toBe(true)
    expect((await run(error, path.join(root, 'other'))).isError).toBe(true)
    await fs.mkdir(child)
    expect((await run(error)).isError).toBe(true)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
