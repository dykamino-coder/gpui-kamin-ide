import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@kamin/bridge-host/main/mcp/tools/ripgrep-path', async (importOriginal) => {
  const original = await importOriginal<typeof import('@kamin/bridge-host/main/mcp/tools/ripgrep-path')>()
  return { ...original, ripgrepPath: vi.fn(original.ripgrepPath) }
})
import { ripgrepPath } from '@kamin/bridge-host/main/mcp/tools/ripgrep-path'
import { newestPaths } from '@kamin/bridge-host/main/mcp/tools/file-order'
import { globQuery, listGlob, ripgrepListArgs } from '@kamin/bridge-host/main/mcp/tools/glob-tool'
import * as local from '@kamin/bridge-host/main/mcp/tools/local-search/local-glob'
import { warmSearch } from '@kamin/bridge-host/main/mcp/tools/warm-search'
import { globSearch } from './file-system'

const text = (r: { content: Array<{ text?: string }> }): string => r.content.map((c) => c.text ?? '').join('')

describe('Glob pattern meaning', () => {
  it('keeps a relative pattern and skips VCS and dependency folders', () => {
    const q = globQuery('src/**/*.ts', '/repo', 'linux')
    expect(q).toEqual({ base: '/repo', pattern: 'src/**/*.ts', skipped: ['.git', '.svn', '.hg', '.bzr', '.jj', '.sl', 'node_modules'] })
    expect(ripgrepListArgs(q).slice(0, 8)).toEqual(['--files', '--null', '--hidden', '--no-ignore', '--no-config', '--follow', '--glob', 'src/**/*.ts'])
    expect(ripgrepListArgs(q).slice(-2)).toEqual(['--', '/repo'])
  })

  it('moves the literal part of an absolute or parent pattern into the base and anchors the rest', () => {
    expect(globQuery('/work/app/src/*.ts', '/repo', 'linux')).toMatchObject({ base: path.resolve('/work/app/src'), pattern: '/*.ts' })
    expect(globQuery('../other/**/*.rs', '/repo/a', 'linux')).toMatchObject({ base: path.resolve('/repo/other'), pattern: '/**/*.rs' })
    expect(globQuery('./x/*.md', '/repo', 'linux').pattern).toBe('x/*.md')
  })

  it('reads Windows separators and drive roots', () => {
    const q = globQuery('C:\\work\\app\\*.ts', 'C:\\repo', 'win32')
    expect(q.pattern).toBe('/*.ts')
    expect(q.base.replace(/\\/g, '/')).toMatch(/work\/app$/)
  })

  it('lists node_modules or .git only when the pattern names them', () => {
    expect(globQuery('node_modules/react/*.json', '/repo', 'linux').skipped).not.toContain('node_modules')
    expect(globQuery('**/*.json', '/repo/node_modules', 'linux').skipped).not.toContain('node_modules')
    expect(globQuery('.git/HEAD', '/repo', 'linux').skipped).not.toContain('.git')
  })
})

let dir = ''
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glob-tool-'))
  const put = (rel: string, ageSeconds: number) => {
    const p = path.join(dir, rel)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, rel)
    const t = Date.now() / 1000 - ageSeconds
    fs.utimesSync(p, t, t)
  }
  put('top.ts', 50)
  put('src/a.ts', 40)
  put('src/deep/b.ts', 10)
  put('src/deep/c.md', 5)
  put('.hidden/d.ts', 30)
  put('dist/e.ts', 20)
  put('node_modules/pkg/f.ts', 1)
  put('.git/g.ts', 1)
  put('bin/[x].ts', 60)
})
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

const rel = (files: string[]): string[] => files.map((f) => path.relative(dir, f).replace(/\\/g, '/'))

for (const engine of ['default', 'ripgrep', 'fast-glob'] as const) {
  describe(`Glob listing with ${engine}`, () => {
    beforeEach(async (ctx) => {
      if (engine === 'default') return
      if (engine === 'ripgrep' && !(await ripgrepPath())) {
        if (process.env.CI) throw new Error('ripgrep is required for Glob tests in CI')
        return ctx.skip('ripgrep is unavailable')
      }
      // Small trees normally finish before either fallback is reached.
      vi.spyOn(local, 'localGlobFiles').mockReturnValue(null)
      vi.spyOn(warmSearch(), 'run').mockResolvedValue(null)
      if (engine === 'fast-glob') vi.mocked(ripgrepPath).mockResolvedValue(null)
    })
    afterEach(() => {
      vi.restoreAllMocks()
      vi.mocked(ripgrepPath).mockReset()
    })

    const list = async (pattern: string, base = dir) => {
      return rel(await newestPaths((await listGlob(globQuery(pattern, base))).files, 0))
    }

    it('matches a slashless pattern at any depth, newest first, with hidden and build folders', async () => {
      const out = await list('*.ts')
      expect(out).toEqual(['src/deep/b.ts', 'dist/e.ts', '.hidden/d.ts', 'src/a.ts', 'top.ts', 'bin/[x].ts'])
    })

    it('anchors a pattern with a folder and an absolute pattern to their base', async () => {
      const a = await list('src/*.ts')
      expect(a).toEqual(['src/a.ts'])
      expect(await list(`${dir.replace(/\\/g, '/')}/src/deep/*.ts`)).toEqual(['src/deep/b.ts'])
      expect(await list('**/*.{md,ts}', path.join(dir, 'src'))).toEqual(['src/deep/c.md', 'src/deep/b.ts', 'src/a.ts'])
    })

    it('lists node_modules when the pattern names it', async () => {
      const out = await list('node_modules/**/*.ts')
      expect(out).toEqual(['node_modules/pkg/f.ts'])
    })

    it('stops at the listing cap', async () => {
      const r = await listGlob(globQuery('**/*.ts', dir), 2)
      expect(r.capped).toBe(true)
      expect(r.files).toHaveLength(2)
    })
  })
}

describe('Glob tool', () => {
  it('does not retry a timed-out listing or report a partial answer as complete', async () => {
    const noLocal = vi.spyOn(local, 'localGlobFiles').mockReturnValue(null)
    const run = vi.spyOn(warmSearch(), 'run').mockResolvedValueOnce({
      stdout: Buffer.from('partial.ts\0'), code: 0, stderr: '', timedOut: true, truncated: false,
    })
    try {
      await expect(listGlob(globQuery('**/*.ts', dir), 1)).rejects.toThrow('Glob search timed out')
    } finally {
      noLocal.mockRestore()
      run.mockRestore()
    }
  })

  it('reports a missing folder instead of an empty match', async () => {
    const r = await globSearch({ pattern: '*.ts', path: path.join(dir, 'nope') })
    expect(r.isError).toBe(true)
    expect(text(r)).toContain('does not exist')
  })
})
