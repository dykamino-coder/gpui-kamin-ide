import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { globSearch, grepSearch, readFile } from './file-system'
import { fallbackResult } from './grep-tool'
import * as rg from '@kamin/bridge-host/main/mcp/tools/ripgrep-path'
import * as local from '@kamin/bridge-host/main/mcp/tools/local-search/local-grep'

let root: string
let cwd: string
const name = path.join('src', 'нидерланды', 'index.ts')

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-paths-'))
  cwd = path.join(root, 'chat')
  for (const dir of [cwd, cwd + '-other']) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    fs.writeFileSync(path.join(dir, name), 'needle')
  }
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

for (const [tool, run, pattern] of [['Glob', globSearch, '**/*.ts'], ['Grep', grepSearch, 'needle']] as const) {
  const list = async (base: string, relative_paths?: boolean, dir?: string, expectNotice = false) => {
    const result = await run({ path: base, pattern, relative_paths }, { cwd: dir })
    expect(result.isError).toBeFalsy()
    const lines = result.content[0]!.text!.split('\n').filter(line => !line.startsWith('Found '))
    // A busy host can exhaust the local walk budget even on this small fixture.
    // The no-rg walker appends a notice after the page of file names.
    const notice = lines.at(-1)?.startsWith('[ripgrep is not installed:')
    if (expectNotice) expect(notice).toBe(true)
    if (tool === 'Grep' && notice) {
      expect(await rg.ripgrepPath()).toBeNull()
      expect(lines.pop()).toMatch(/built-in fallback.*node_modules and VCS directories are skipped\.\]$/)
    }
    return lines
  }
  if (tool === 'Grep') it('keeps fallback notices separate from relative paths without ripgrep', async () => {
    const walk = vi.spyOn(local, 'localGrep').mockReturnValue(null)
    const binary = vi.spyOn(rg, 'ripgrepPath').mockResolvedValue(null)
    try {
      expect(await list('src', true, cwd, true)).toEqual([name])
    } finally {
      binary.mockRestore()
      walk.mockRestore()
    }
  })
  it(tool + ' keeps absolute defaults and allows a Read from the tab working directory', async () => {
    expect(await list('src', undefined, cwd)).toEqual([path.join(cwd, name)])
    expect(await list(cwd, true)).toEqual([path.join(cwd, name)])
    const files = await list('src', true, cwd + path.sep)
    expect(files).toEqual([name])
    expect((await readFile({ file_path: files[0] }, { cwd })).content[0]!.text).toContain('needle')
  })
  it(tool + ' leaves siblings with the same prefix absolute', async () => {
    expect((await list(root, true, cwd)).sort()).toEqual([name, path.join(cwd + '-other', name)].sort())
  })
}

it('shortens fallback file paths only after pagination', () => {
  const text = fallbackResult(['skip', path.join(cwd, name)], 1, 1, false, 1000, '', {
    cwd, outputMode: 'files_with_matches', relativePaths: true,
  }).content[0]!.text
  expect(text).toContain('Found 1 file\n' + name)
  expect(text).not.toContain(cwd)
})
