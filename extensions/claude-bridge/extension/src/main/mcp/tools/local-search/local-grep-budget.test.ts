import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { localGrep, type LocalGrepOptions } from './local-grep'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-grep-budget-'))
const file = path.join(dir, 'large.txt')
const options: LocalGrepOptions = {
  pattern: 'needle', searchPath: file, outputMode: 'files_with_matches', globs: [],
  vcsDirectories: [], caseInsensitive: false, showLineNumbers: false, multiline: false, maxColumns: 100,
}

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

it('hands an over-budget file to ripgrep before reading its contents', () => {
  fs.writeFileSync(file, 'needle')
  const wholeFile = vi.spyOn(fs, 'readFileSync')
  const read = vi.spyOn(fs, 'readSync')
  expect(localGrep(options, { bytes: 5, entries: 10, deadline: Infinity })).toBeNull()
  expect(wholeFile).not.toHaveBeenCalledWith(file)
  expect(read).not.toHaveBeenCalled()
  expect(localGrep(options, { bytes: 6, entries: 10, deadline: Infinity })?.stdout).toBe(file + '\n')
})
